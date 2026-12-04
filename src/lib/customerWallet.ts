import type { PoolClient } from "pg";
import {
  DEFAULT_REFUND_POLICY,
  WALLET_PAYMENT_MODE_NAME,
  normalizeRefundPolicy,
  type RefundPolicy,
  type WalletEntry,
} from "@/lib/refundPolicy";

/**
 * Customer store-credit wallet (shared by POS and the online store), POS refund
 * payouts and the refund policy setting. All money changes are ledger rows;
 * the balance is the sum of the ledger.
 */

type Db = Pick<PoolClient, "query">;

const round2 = (n: number) => Math.round(n * 100) / 100;

async function tableExists(db: Db, schema: string, table: string) {
  const res = await db.query(
    `SELECT 1 FROM information_schema.tables WHERE table_schema = $1 AND table_name = $2 LIMIT 1`,
    [schema, table]
  );
  return Boolean(res.rowCount);
}

/** Create the wallet, payout and policy tables (checked first, so no DDL lock on every call). */
export async function ensureWalletSchema(db: Db, schema: string) {
  const s = `"${schema}"`;
  if (!(await tableExists(db, schema, "customer_wallet_ledger"))) {
    await db.query(`
      CREATE TABLE IF NOT EXISTS ${s}.customer_wallet_ledger (
        id BIGSERIAL PRIMARY KEY,
        customer_id BIGINT NOT NULL,
        entry_type VARCHAR(10) NOT NULL CHECK (entry_type IN ('credit', 'debit')),
        amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
        source VARCHAR(30) NOT NULL,
        ref_type VARCHAR(40),
        ref_id VARCHAR(60),
        note TEXT,
        balance_after NUMERIC(12,2) NOT NULL DEFAULT 0,
        created_by VARCHAR(150),
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_customer_wallet_ledger_ref
        ON ${s}.customer_wallet_ledger (source, ref_type, ref_id)
        WHERE ref_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_customer_wallet_ledger_customer
        ON ${s}.customer_wallet_ledger (customer_id, id);
    `);
  }
  if (!(await tableExists(db, schema, "pos_refund_payouts"))) {
    await db.query(`
      CREATE TABLE IF NOT EXISTS ${s}.pos_refund_payouts (
        id BIGSERIAL PRIMARY KEY,
        sales_return_id BIGINT NOT NULL,
        sales_header_id BIGINT,
        amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
        payment_mode_id INT,
        payment_mode_name VARCHAR(120),
        paid_by VARCHAR(150),
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_pos_refund_payouts_return ON ${s}.pos_refund_payouts (sales_return_id);
    `);
  }
  if (!(await tableExists(db, schema, "refund_policy_settings"))) {
    await db.query(`
      CREATE TABLE IF NOT EXISTS ${s}.refund_policy_settings (
        id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
        settings JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_by VARCHAR(150),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
    `);
  }
  if (await tableExists(db, schema, "payment_modes")) {
    await db.query(
      `INSERT INTO ${s}.payment_modes (name, is_default, is_active)
       VALUES ($1, FALSE, TRUE)
       ON CONFLICT (name) DO NOTHING`,
      [WALLET_PAYMENT_MODE_NAME]
    );
  }
}

export async function loadRefundPolicy(db: Db, schema: string): Promise<RefundPolicy> {
  if (!(await tableExists(db, schema, "refund_policy_settings"))) return { ...DEFAULT_REFUND_POLICY };
  const res = await db.query(`SELECT settings FROM "${schema}".refund_policy_settings WHERE id = 1`);
  return normalizeRefundPolicy(res.rows[0]?.settings);
}

export async function saveRefundPolicy(db: Db, schema: string, policy: RefundPolicy, user: string) {
  await ensureWalletSchema(db, schema);
  await db.query(
    `INSERT INTO "${schema}".refund_policy_settings (id, settings, updated_by, updated_at)
     VALUES (1, $1::jsonb, $2, NOW())
     ON CONFLICT (id) DO UPDATE SET settings = EXCLUDED.settings, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [JSON.stringify(normalizeRefundPolicy(policy)), user]
  );
}

export async function getWalletPaymentModeId(db: Db, schema: string): Promise<number | null> {
  if (!(await tableExists(db, schema, "payment_modes"))) return null;
  const res = await db.query(`SELECT id FROM "${schema}".payment_modes WHERE name = $1 LIMIT 1`, [
    WALLET_PAYMENT_MODE_NAME,
  ]);
  return res.rows[0]?.id ? Number(res.rows[0].id) : null;
}

/** Serialise wallet changes per customer inside the current transaction. */
async function lockWallet(db: Db, schema: string, customerId: number) {
  await db.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`${schema}:wallet:${customerId}`]);
}

export async function getWalletBalance(db: Db, schema: string, customerId: number, lock = false): Promise<number> {
  if (!(await tableExists(db, schema, "customer_wallet_ledger"))) return 0;
  if (lock) await lockWallet(db, schema, customerId);
  const res = await db.query(
    `SELECT COALESCE(SUM(CASE WHEN entry_type = 'credit' THEN amount ELSE -amount END), 0) AS balance
     FROM "${schema}".customer_wallet_ledger
     WHERE customer_id = $1`,
    [customerId]
  );
  return round2(Number(res.rows[0]?.balance || 0));
}

export class WalletError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WalletError";
  }
}

/**
 * A wallet needs a known customer we can find again: not the walk-in/cash
 * customer and with a phone or email on file.
 */
export async function assertWalletEligibleCustomer(db: Db, schema: string, customerId: number) {
  if (!Number.isInteger(customerId) || customerId <= 0) {
    throw new WalletError("Select a registered customer to use store credit.");
  }
  const res = await db.query(
    `SELECT id, COALESCE(name, cust_name, '') AS name, phone, email
     FROM "${schema}".customers WHERE id = $1 LIMIT 1`,
    [customerId]
  );
  const row = res.rows[0];
  if (!row) throw new WalletError("Customer not found.");
  const name = String(row.name || "").toLowerCase();
  if (/walk[\s-]?in|cash customer|^cash$/.test(name) || (!row.phone && !row.email)) {
    throw new WalletError("Store credit needs a registered customer with a phone number or email.");
  }
}

type WalletMove = {
  customerId: number;
  amount: number;
  source: string;
  refType: string;
  refId: string | number;
  note?: string | null;
  createdBy?: string | null;
};

/** Add credit. Idempotent on (source, refType, refId): a repeat returns the existing entry. */
export async function creditWallet(db: Db, schema: string, move: WalletMove) {
  const amount = round2(move.amount);
  if (!(amount > 0)) return null;
  await ensureWalletSchema(db, schema);
  await lockWallet(db, schema, move.customerId);
  const existing = await db.query(
    `SELECT id, balance_after FROM "${schema}".customer_wallet_ledger
     WHERE source = $1 AND ref_type = $2 AND ref_id = $3 LIMIT 1`,
    [move.source, move.refType, String(move.refId)]
  );
  if (existing.rowCount) return { id: Number(existing.rows[0].id), balance: Number(existing.rows[0].balance_after), duplicate: true };
  const balance = await getWalletBalance(db, schema, move.customerId);
  const after = round2(balance + amount);
  const res = await db.query(
    `INSERT INTO "${schema}".customer_wallet_ledger
       (customer_id, entry_type, amount, source, ref_type, ref_id, note, balance_after, created_by)
     VALUES ($1, 'credit', $2, $3, $4, $5, $6, $7, $8)
     RETURNING id`,
    [move.customerId, amount, move.source, move.refType, String(move.refId), move.note || null, after, move.createdBy || null]
  );
  return { id: Number(res.rows[0].id), balance: after, duplicate: false };
}

/** Spend credit. Refuses to go below zero. */
export async function debitWallet(db: Db, schema: string, move: WalletMove) {
  const amount = round2(move.amount);
  if (!(amount > 0)) return null;
  await ensureWalletSchema(db, schema);
  await lockWallet(db, schema, move.customerId);
  const balance = await getWalletBalance(db, schema, move.customerId);
  if (amount > balance + 0.001) {
    throw new WalletError(`Store credit balance is ₹${balance.toFixed(2)}; cannot use ₹${amount.toFixed(2)}.`);
  }
  const after = round2(balance - amount);
  const res = await db.query(
    `INSERT INTO "${schema}".customer_wallet_ledger
       (customer_id, entry_type, amount, source, ref_type, ref_id, note, balance_after, created_by)
     VALUES ($1, 'debit', $2, $3, $4, $5, $6, $7, $8)
     RETURNING id`,
    [move.customerId, amount, move.source, move.refType, String(move.refId), move.note || null, after, move.createdBy || null]
  );
  return { id: Number(res.rows[0].id), balance: after };
}

export async function getWalletHistory(db: Db, schema: string, customerId: number, limit = 50): Promise<WalletEntry[]> {
  if (!(await tableExists(db, schema, "customer_wallet_ledger"))) return [];
  const res = await db.query(
    `SELECT id, customer_id, entry_type, amount, source, ref_type, ref_id, note, balance_after, created_by,
            to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS') AS created_at
     FROM "${schema}".customer_wallet_ledger
     WHERE customer_id = $1
     ORDER BY id DESC
     LIMIT $2`,
    [customerId, limit]
  );
  return res.rows.map((r) => ({
    ...r,
    id: Number(r.id),
    customer_id: Number(r.customer_id),
    amount: Number(r.amount),
    balance_after: Number(r.balance_after),
  })) as WalletEntry[];
}
