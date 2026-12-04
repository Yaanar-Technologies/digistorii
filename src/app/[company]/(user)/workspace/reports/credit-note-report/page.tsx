"use client";

import { useEffect, useState } from "react";
import { useTenant } from "@/context/TenantContext";
import { apiFetch } from "@/lib/apiFetch";
import type { CreditNoteReport } from "@/lib/refundPolicy";

const money = (n: number) => `₹${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const dmy = (v: string) => {
  const [y, m, d] = String(v || "").split("-");
  return y && m && d ? `${d}-${m}-${y}` : v;
};

/** Credit notes (POS returns and online refunds), separate from sales. */
export default function CreditNoteReportPage() {
  const { company } = useTenant();
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(`${today.slice(0, 8)}01`);
  const [to, setTo] = useState(today);
  const [channel, setChannel] = useState<"all" | "pos" | "ecom">("all");
  const [report, setReport] = useState<CreditNoteReport | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!company) return;
    let active = true;
    apiFetch(`/api/${company}/reports/credit-notes?from=${from}&to=${to}&channel=${channel}`, company)
      .then((res) => res.json())
      .then((data) => {
        if (!active) return;
        if (!data?.success) {
          setError(data?.error || "Could not load the report.");
          setReport(null);
        } else {
          setError("");
          setReport({ rows: data.rows || [], totals: data.totals });
        }
      })
      .catch(() => active && setError("Could not load the report."))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [company, from, to, channel]);

  const exportCsv = () => {
    if (!report) return;
    const head = ["Channel", "Credit Note", "Date", "Customer", "Phone", "Against Bill/Order", "Exchange Bill", "Reason", "Credit", "Adjusted", "Refunded", "Store Credit", "Settlement"];
    const lines = report.rows.map((r) =>
      [r.channel.toUpperCase(), r.credit_note_no, r.date, r.customer_name || "", r.customer_phone || "", r.against_bill || "", r.exchange_bill || "", r.reason || "", r.credit_amount, r.adjusted_in_exchange, r.refund_paid, r.wallet_credit, r.settlement]
        .map((v) => `"${String(v).replace(/"/g, '""')}"`)
        .join(",")
    );
    const blob = new Blob([[head.join(","), ...lines].join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `credit-notes-${from}-to-${to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const t = report?.totals;
  return (
    <div className="space-y-4 p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Credit Note Report</h1>
          <p className="text-sm text-gray-500">
            Returns and how each was settled: adjusted against a new bill, refunded, or added to store credit.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-xs font-medium text-gray-600">
            From
            <input type="date" value={from} onChange={(e) => { setLoading(true); setFrom(e.target.value); }} className="rounded-md border px-2 py-1.5 text-sm" />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-gray-600">
            To
            <input type="date" value={to} onChange={(e) => { setLoading(true); setTo(e.target.value); }} className="rounded-md border px-2 py-1.5 text-sm" />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-gray-600">
            Channel
            <select value={channel} onChange={(e) => { setLoading(true); setChannel(e.target.value as "all" | "pos" | "ecom"); }} className="rounded-md border px-2 py-1.5 text-sm">
              <option value="all">All</option>
              <option value="pos">In store (POS)</option>
              <option value="ecom">Online</option>
            </select>
          </label>
          <button type="button" onClick={exportCsv} disabled={!report?.rows.length} className="rounded-md border border-gray-300 px-3 py-1.5 text-sm hover:bg-gray-50 disabled:opacity-50">
            Export CSV
          </button>
        </div>
      </div>

      {t && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          {[
            ["Credit notes", String(t.count)],
            ["Total credit", money(t.credit_amount)],
            ["Adjusted in exchange", money(t.adjusted_in_exchange)],
            ["Refunded", money(t.refund_paid)],
            ["To store credit", money(t.wallet_credit)],
          ].map(([label, value]) => (
            <div key={label} className="rounded-xl border border-gray-200 bg-white p-3">
              <div className="text-xs text-gray-500">{label}</div>
              <div className="text-lg font-semibold text-gray-900">{value}</div>
            </div>
          ))}
        </div>
      )}

      {error && <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}

      <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
        <table className="min-w-full text-left text-sm">
          <thead className="bg-gray-50 text-gray-600">
            <tr>
              <th className="px-3 py-2">Credit Note</th>
              <th className="px-3 py-2">Date</th>
              <th className="px-3 py-2">Channel</th>
              <th className="px-3 py-2">Customer</th>
              <th className="px-3 py-2">Against</th>
              <th className="px-3 py-2">Exchange Bill</th>
              <th className="px-3 py-2">Reason</th>
              <th className="px-3 py-2 text-right">Credit</th>
              <th className="px-3 py-2">Settlement</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={9} className="px-3 py-6 text-center text-gray-500">Loading…</td></tr>
            ) : !report?.rows.length ? (
              <tr><td colSpan={9} className="px-3 py-6 text-center text-gray-500">No credit notes in this period.</td></tr>
            ) : (
              report.rows.map((r) => (
                <tr key={`${r.channel}-${r.credit_note_no}`} className="border-t border-gray-100">
                  <td className="px-3 py-2 font-mono text-xs">{r.credit_note_no}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{dmy(r.date)}</td>
                  <td className="px-3 py-2">{r.channel === "pos" ? "POS" : "Online"}</td>
                  <td className="px-3 py-2">{r.customer_name || "-"}{r.customer_phone ? <div className="text-xs text-gray-500">{r.customer_phone}</div> : null}</td>
                  <td className="px-3 py-2 font-mono text-xs">{r.against_bill || "-"}</td>
                  <td className="px-3 py-2 font-mono text-xs">{r.exchange_bill || "-"}</td>
                  <td className="px-3 py-2">{r.reason || "-"}</td>
                  <td className="px-3 py-2 text-right font-semibold">{money(r.credit_amount)}</td>
                  <td className="px-3 py-2 text-xs text-gray-700">{r.settlement}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
