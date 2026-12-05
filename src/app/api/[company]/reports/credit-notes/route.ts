import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";
import { requireStaff } from "@/lib/apiGuard";
import { ensureSalesReturnColumns } from "@/lib/salesReturns";
import type { CreditNoteReport, CreditNoteRow } from "@/lib/refundPolicy";

type Ctx = { params: Promise<{ company: string }> };

const round2 = (n: number) => Math.round(n * 100) / 100;
const isoDate = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

async function tableExists(schema: string, table: string) {
  const r = await pool.query(
    `SELECT 1 FROM information_schema.tables WHERE table_schema = $1 AND table_name = $2 LIMIT 1`,
    [schema, table]
  );
  return Boolean(r.rowCount);
}

/**
 * Credit note report (separate from sales): POS return credit notes and online
 * return refunds, with how each was settled (adjusted in exchange, refunded,
 * or added to the wallet). GET ?from=YYYY-MM-DD&to=YYYY-MM-DD&channel=all|pos|ecom
 */
export async function GET(req: NextRequest, ctx: Ctx) {
  const { company } = await ctx.params;
  const g = await requireStaff(req, company, { permission: "reports_access" });
  if (!g.ok) return g.response;
  const sp = req.nextUrl.searchParams;
  const today = new Date().toISOString().slice(0, 10);
  const from = isoDate(sp.get("from")) || `${today.slice(0, 8)}01`;
  const to = isoDate(sp.get("to")) || today;
  const channel = sp.get("channel") === "pos" ? "pos" : sp.get("channel") === "ecom" ? "ecom" : "all";
  const s = `"${g.schema}"`;
  const rows: CreditNoteRow[] = [];

  try {
    if (channel !== "ecom" && (await tableExists(g.schema, "sales_returns"))) {
      await ensureSalesReturnColumns(pool, g.schema);
      const pos = await pool.query(
        `SELECT sr.id, sr.return_no, to_char(sr.txn_date, 'YYYY-MM-DD') AS date,
                COALESCE(c.name, c.cust_name) AS customer_name, c.phone AS customer_phone,
                orig.sales_no AS against_bill, ex.sales_no AS exchange_bill, sr.reason,
                sr.refund_amount, sr.adjusted_amount, sr.refund_paid, sr.wallet_credit, sr.refund_mode,
                (SELECT string_agg(DISTINCT p.payment_mode_name, ', ') FROM ${s}.pos_refund_payouts p
                  WHERE p.sales_return_id = sr.id) AS payout_modes
         FROM ${s}.sales_returns sr
         LEFT JOIN ${s}.sales_header orig ON orig.id = sr.sales_invoice_id
         LEFT JOIN ${s}.sales_header ex ON ex.id = sr.sales_header_id
         LEFT JOIN ${s}.customers c ON c.id = COALESCE(sr.customer_id, orig.customer_id)
         WHERE sr.txn_date BETWEEN $1::date AND $2::date
         ORDER BY sr.txn_date DESC, sr.id DESC`,
        [from, to]
      ).catch(async (err) => {
        // pos_refund_payouts may not exist yet on tenants that never settled a refund
        if (String(err?.message || "").includes("pos_refund_payouts")) {
          return pool.query(
            `SELECT sr.id, sr.return_no, to_char(sr.txn_date, 'YYYY-MM-DD') AS date,
                    COALESCE(c.name, c.cust_name) AS customer_name, c.phone AS customer_phone,
                    orig.sales_no AS against_bill, ex.sales_no AS exchange_bill, sr.reason,
                    sr.refund_amount, sr.adjusted_amount, sr.refund_paid, sr.wallet_credit, sr.refund_mode,
                    NULL AS payout_modes
             FROM ${s}.sales_returns sr
             LEFT JOIN ${s}.sales_header orig ON orig.id = sr.sales_invoice_id
             LEFT JOIN ${s}.sales_header ex ON ex.id = sr.sales_header_id
             LEFT JOIN ${s}.customers c ON c.id = COALESCE(sr.customer_id, orig.customer_id)
             WHERE sr.txn_date BETWEEN $1::date AND $2::date
             ORDER BY sr.txn_date DESC, sr.id DESC`,
            [from, to]
          );
        }
        throw err;
      });
      for (const r of pos.rows) {
        const credit = Number(r.refund_amount || 0);
        const refundPaid = Number(r.refund_paid || 0);
        const wallet = Number(r.wallet_credit || 0);
        // Returns saved before credit note settlement was recorded: whole credit was adjusted on the bill
        const adjusted = r.return_no ? Number(r.adjusted_amount || 0) : round2(credit - refundPaid - wallet);
        const parts = [
          adjusted > 0 ? `Adjusted in exchange ₹${adjusted.toFixed(2)}` : "",
          refundPaid > 0 ? `Refunded ₹${refundPaid.toFixed(2)}${r.payout_modes ? ` (${r.payout_modes})` : ""}` : "",
          wallet > 0 ? `Store credit ₹${wallet.toFixed(2)}` : "",
        ].filter(Boolean);
        rows.push({
          channel: "pos",
          credit_note_no: r.return_no || `SR-${r.id}`,
          date: r.date,
          customer_name: r.customer_name || null,
          customer_phone: r.customer_phone || null,
          against_bill: r.against_bill || null,
          exchange_bill: r.exchange_bill || null,
          reason: r.reason || null,
          credit_amount: credit,
          adjusted_in_exchange: adjusted,
          refund_paid: refundPaid,
          wallet_credit: wallet,
          settlement: parts.join(" · ") || "-",
        });
      }
    }

    if (channel !== "pos" && (await tableExists(g.schema, "order_returns"))) {
      const hasCn = await tableExists(g.schema, "credit_notes");
      const ecom = await pool.query(
        `SELECT r.id, to_char(r.updated_at, 'YYYY-MM-DD') AS date, r.return_reason, r.refund_amount, r.refund_id,
                r.status, o.order_no, COALESCE(c.name, c.cust_name) AS customer_name, c.phone AS customer_phone,
                ${hasCn ? "cn.credit_note_no" : "NULL"} AS credit_note_no,
                to_jsonb(r) ->> 'refund_method' AS refund_method
         FROM ${s}.order_returns r
         JOIN ${s}.online_orders o ON o.id = r.order_id
         LEFT JOIN ${s}.customers c ON c.id = COALESCE(r.customer_id, o.customer_id)
         ${hasCn ? `LEFT JOIN ${s}.credit_notes cn ON cn.return_id = r.id` : ""}
         WHERE r.status = 'refunded' AND r.updated_at::date BETWEEN $1::date AND $2::date
         ORDER BY r.updated_at DESC, r.id DESC`,
        [from, to]
      );
      for (const r of ecom.rows) {
        const amount = Number(r.refund_amount || 0);
        const method = String(r.refund_method || "");
        const toWallet = method === "store_credit" || String(r.refund_id || "").startsWith("STORE-CREDIT-");
        rows.push({
          channel: "ecom",
          credit_note_no: r.credit_note_no || `RET-${r.id}`,
          date: r.date,
          customer_name: r.customer_name || null,
          customer_phone: r.customer_phone || null,
          against_bill: r.order_no || null,
          exchange_bill: null,
          reason: r.return_reason || null,
          credit_amount: amount,
          adjusted_in_exchange: 0,
          refund_paid: toWallet ? 0 : amount,
          wallet_credit: toWallet ? amount : 0,
          settlement: toWallet
            ? `Store credit ₹${amount.toFixed(2)}`
            : `Refunded ₹${amount.toFixed(2)}${method === "manual_bank_transfer" ? " (bank transfer)" : r.refund_id && !String(r.refund_id).includes("-REFUND-") ? " (to original payment)" : ""}`,
        });
      }
    }

    rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    const report: CreditNoteReport = {
      rows,
      totals: {
        count: rows.length,
        credit_amount: round2(rows.reduce((t, r) => t + r.credit_amount, 0)),
        adjusted_in_exchange: round2(rows.reduce((t, r) => t + r.adjusted_in_exchange, 0)),
        refund_paid: round2(rows.reduce((t, r) => t + r.refund_paid, 0)),
        wallet_credit: round2(rows.reduce((t, r) => t + r.wallet_credit, 0)),
      },
    };
    return NextResponse.json({ success: true, from, to, channel, ...report });
  } catch (err) {
    console.error("Credit note report error:", err);
    return NextResponse.json({ success: false, error: "Failed to load credit note report" }, { status: 500 });
  }
}
