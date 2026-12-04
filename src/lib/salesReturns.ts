import type { PoolClient } from "pg";

/**
 * POS sales returns (credit notes): extra columns, credit note numbering and
 * server-side valuation of returned lines. Server only.
 *
 * Credit for a returned unit = what the customer actually paid for it on the
 * original bill: sales_detail.line_total / qty (after discount, incl. GST).
 * Prices sent by the browser are ignored.
 */

type Db = Pick<PoolClient, "query">;

const round2 = (n: number) => Math.round(n * 100) / 100;

async function columnExists(db: Db, schema: string, table: string, column: string) {
  const res = await db.query(
    `SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 AND column_name = $3 LIMIT 1`,
    [schema, table, column]
  );
  return Boolean(res.rowCount);
}

/** Add the credit note columns once (checked first so normal saves take no DDL lock). */
export async function ensureSalesReturnColumns(db: Db, schema: string) {
  const s = `"${schema}"`;
  if (!(await columnExists(db, schema, "sales_returns", "return_no"))) {
    await db.query(`
      ALTER TABLE ${s}.sales_returns
        ADD COLUMN IF NOT EXISTS return_no VARCHAR(30),
        ADD COLUMN IF NOT EXISTS sales_header_id BIGINT,
        ADD COLUMN IF NOT EXISTS customer_id BIGINT,
        ADD COLUMN IF NOT EXISTS reason VARCHAR(120),
        ADD COLUMN IF NOT EXISTS taxable_amount NUMERIC(12,2) DEFAULT 0,
        ADD COLUMN IF NOT EXISTS tax_amount NUMERIC(12,2) DEFAULT 0,
        ADD COLUMN IF NOT EXISTS adjusted_amount NUMERIC(12,2) DEFAULT 0,
        ADD COLUMN IF NOT EXISTS refund_due NUMERIC(12,2) DEFAULT 0,
        ADD COLUMN IF NOT EXISTS refund_paid NUMERIC(12,2) DEFAULT 0,
        ADD COLUMN IF NOT EXISTS wallet_credit NUMERIC(12,2) DEFAULT 0,
        ADD COLUMN IF NOT EXISTS refund_mode VARCHAR(20);
      CREATE UNIQUE INDEX IF NOT EXISTS uq_sales_returns_return_no
        ON ${s}.sales_returns (return_no) WHERE return_no IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_sales_returns_sales_header ON ${s}.sales_returns (sales_header_id);
    `);
  }
  if (!(await columnExists(db, schema, "sales_return_items", "line_total"))) {
    await db.query(`
      ALTER TABLE ${s}.sales_return_items
        ADD COLUMN IF NOT EXISTS tax_amount NUMERIC(12,2) DEFAULT 0,
        ADD COLUMN IF NOT EXISTS line_total NUMERIC(12,2) DEFAULT 0;
    `);
  }
}

/** CN-YYYYMMDD-0001, sequential per day; serialised with an advisory lock. */
export async function generateReturnNo(db: Db, schema: string, date: string | Date = new Date()) {
  const d = typeof date === "string" ? new Date(`${date.slice(0, 10)}T00:00:00`) : date;
  const ymd = Number.isNaN(d.getTime())
    ? new Date().toISOString().slice(0, 10).replace(/-/g, "")
    : `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  const prefix = `CN-${ymd}-`;
  await db.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`${schema}:credit_note_no`]);
  const res = await db.query(
    `SELECT return_no FROM "${schema}".sales_returns
     WHERE return_no LIKE $1
     ORDER BY return_no DESC
     LIMIT 1`,
    [`${prefix}%`]
  );
  const last = Number(String(res.rows[0]?.return_no || "").slice(prefix.length)) || 0;
  return `${prefix}${String(last + 1).padStart(4, "0")}`;
}

export type ReturnLineInput = {
  sales_invoice_line_id: number | string;
  product_id?: number | string;
  returned_qty: number | string;
  warehouse_id?: number | string | null;
  locator_id?: number | string | null;
};

export type ComputedReturnLine = {
  sales_invoice_line_id: number;
  product_id: number;
  returned_qty: number;
  unit_price: number; // credit per unit incl. GST
  tax_amount: number;
  line_total: number;
  warehouse_id: number | null;
  locator_id: number | null;
};

export class ReturnValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReturnValidationError";
  }
}

/**
 * Value the returned lines from the original bill and check them:
 * the line must belong to that bill, the quantity must not exceed what is
 * still returnable (sold - already returned). Locks the bill's lines.
 */
export async function computeReturnLines(
  db: Db,
  schema: string,
  salesInvoiceId: number,
  items: ReturnLineInput[]
): Promise<{ lines: ComputedReturnLine[]; total: number; tax: number; taxable: number }> {
  if (!Number.isInteger(salesInvoiceId) || salesInvoiceId <= 0) {
    throw new ReturnValidationError("Original bill is required for a return.");
  }
  const merged = new Map<number, ReturnLineInput & { qty: number }>();
  for (const item of items || []) {
    const lineId = Number(item.sales_invoice_line_id);
    const qty = Number(item.returned_qty);
    if (!Number.isInteger(lineId) || lineId <= 0 || !(qty > 0)) continue;
    const prev = merged.get(lineId);
    merged.set(lineId, { ...item, qty: (prev?.qty || 0) + qty });
  }
  if (!merged.size) throw new ReturnValidationError("Select at least one item and quantity to return.");

  const lineIds = Array.from(merged.keys());
  const res = await db.query(
    `SELECT sd.id, sd.product_id, sd.qty, sd.tax_amount, sd.line_total
     FROM "${schema}".sales_detail sd
     WHERE sd.sales_id = $1 AND sd.id = ANY($2::int[])
     FOR UPDATE`,
    [salesInvoiceId, lineIds]
  );
  const found = new Map<number, Record<string, unknown>>(res.rows.map((r) => [Number(r.id), r]));
  const prevRes = await db.query(
    `SELECT sri.sales_invoice_line_id, COALESCE(SUM(sri.returned_qty), 0) AS returned
     FROM "${schema}".sales_return_items sri
     WHERE sri.sales_invoice_line_id = ANY($1::int[])
     GROUP BY sri.sales_invoice_line_id`,
    [lineIds]
  );
  const already = new Map<number, number>(prevRes.rows.map((r) => [Number(r.sales_invoice_line_id), Number(r.returned)]));

  const lines: ComputedReturnLine[] = [];
  for (const [lineId, input] of merged) {
    const row = found.get(lineId);
    if (!row) throw new ReturnValidationError(`Line ${lineId} is not on the original bill.`);
    if (input.product_id != null && String(input.product_id) !== "" && Number(input.product_id) !== Number(row.product_id)) {
      throw new ReturnValidationError(`Line ${lineId}: product does not match the original bill.`);
    }
    const soldQty = Number(row.qty || 0);
    const returnable = soldQty - (already.get(lineId) || 0);
    if (input.qty > returnable + 1e-9) {
      throw new ReturnValidationError(
        `Line ${lineId}: only ${Math.max(0, returnable)} of ${soldQty} can still be returned.`
      );
    }
    const unit = soldQty > 0 ? Number(row.line_total || 0) / soldQty : 0;
    const unitTax = soldQty > 0 ? Number(row.tax_amount || 0) / soldQty : 0;
    lines.push({
      sales_invoice_line_id: lineId,
      product_id: Number(row.product_id),
      returned_qty: input.qty,
      unit_price: round2(unit),
      tax_amount: round2(unitTax * input.qty),
      line_total: round2(unit * input.qty),
      warehouse_id: input.warehouse_id ? Number(input.warehouse_id) : null,
      locator_id: input.locator_id ? Number(input.locator_id) : null,
    });
  }
  const total = round2(lines.reduce((s, l) => s + l.line_total, 0));
  const tax = round2(lines.reduce((s, l) => s + l.tax_amount, 0));
  return { lines, total, tax, taxable: round2(total - tax) };
}

export type BillReturnInfo = {
  return_no: string | null;
  against_bill: string | null;
  reason: string | null;
  credit_amount: number;
  tax_amount: number;
  adjusted_amount: number;
  refund_paid: number;
  refund_mode_name: string | null;
  wallet_credit: number;
  items: Array<{ product_name: string; sku: string | null; qty: number; unit_price: number; line_total: number; tax_amount: number }>;
};

/** Credit note details for a bill (the new/exchange bill that carried the return), or null. */
export async function loadBillReturnInfo(db: Db, schema: string, salesHeaderId: number): Promise<BillReturnInfo | null> {
  if (!(await columnExists(db, schema, "sales_returns", "sales_header_id"))) return null;
  const r = await db.query(
    `SELECT sr.id, sr.return_no, sr.reason, sr.refund_amount, sr.tax_amount, sr.adjusted_amount,
            sr.refund_paid, sr.wallet_credit, orig.sales_no AS against_bill,
            (SELECT string_agg(DISTINCT COALESCE(p.payment_mode_name, ''), ', ')
               FROM "${schema}".pos_refund_payouts p WHERE p.sales_return_id = sr.id) AS refund_mode_name
     FROM "${schema}".sales_returns sr
     LEFT JOIN "${schema}".sales_header orig ON orig.id = sr.sales_invoice_id
     WHERE sr.sales_header_id = $1
     ORDER BY sr.id DESC
     LIMIT 1`,
    [salesHeaderId]
  ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
  const head = r.rows[0];
  if (!head) return null;
  const items = await db.query(
    `SELECT COALESCE(p.name, '') AS product_name, pv.sku, sri.returned_qty, sri.unit_price, sri.line_total, sri.tax_amount
     FROM "${schema}".sales_return_items sri
     LEFT JOIN "${schema}".product_variants pv ON pv.id = sri.product_id
     LEFT JOIN "${schema}".products p ON p.id = pv.product_id
     WHERE sri.sales_return_id = $1
     ORDER BY sri.id`,
    [head.id]
  );
  return {
    return_no: (head.return_no as string) || null,
    against_bill: (head.against_bill as string) || null,
    reason: (head.reason as string) || null,
    credit_amount: Number(head.refund_amount || 0),
    tax_amount: Number(head.tax_amount || 0),
    adjusted_amount: Number(head.adjusted_amount || 0),
    refund_paid: Number(head.refund_paid || 0),
    refund_mode_name: (head.refund_mode_name as string) || null,
    wallet_credit: Number(head.wallet_credit || 0),
    items: items.rows.map((i) => ({
      product_name: String(i.product_name || ""),
      sku: (i.sku as string) || null,
      qty: Number(i.returned_qty || 0),
      unit_price: Number(i.unit_price || 0),
      // Older return lines have no stored line_total (0): fall back to qty x unit price
      line_total:
        Number(i.line_total || 0) > 0
          ? Number(i.line_total)
          : Math.round(Number(i.returned_qty || 0) * Number(i.unit_price || 0) * 100) / 100,
      tax_amount: Number(i.tax_amount || 0),
    })),
  };
}
