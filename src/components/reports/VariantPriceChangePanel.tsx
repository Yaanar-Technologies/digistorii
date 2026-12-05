"use client";

import type { VariantPriceAnalysis } from "@/lib/variantPriceAnalysis";

const money = (value: number | null | undefined) =>
  value == null || !Number.isFinite(Number(value))
    ? "-"
    : `₹${Number(value).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const pct = (value: number | null | undefined) =>
  value == null || !Number.isFinite(Number(value)) ? "-" : `${Number(value).toFixed(2)}%`;

const tone = (value: number | null | undefined) =>
  value == null ? "text-slate-400" : value < 0 ? "text-red-600" : value < 15 ? "text-amber-700" : "text-emerald-700";

const dmy = (value: string | null | undefined) => {
  if (!value) return "-";
  const [y, m, d] = value.split("-");
  return y && m && d ? `${d}-${m}-${y}` : value;
};

/**
 * Average landed cost and old vs new price, with profit margin on each
 * (margin on selling price excl. GST).
 */
export default function VariantPriceChangePanel({ analysis }: { analysis?: VariantPriceAnalysis | null }) {
  if (!analysis || (!analysis.current && !analysis.previous)) {
    return (
      <div className="mt-3 pt-3 border-t border-slate-100 text-[11px] text-slate-500">
        No price set for this variant yet, so average landed margin and old/new price are not available.
      </div>
    );
  }

  const { current, previous } = analysis;
  const rows: Array<{
    label: string;
    landed: number | null | undefined;
    exGst: number | null | undefined;
    mrp: number | null | undefined;
    marginAmount: number | null | undefined;
    marginPercent: number | null | undefined;
    from: string | null | undefined;
    note?: string;
  }> = [
    {
      label: "Old price",
      landed: previous?.landed_price,
      exGst: previous?.unit_price,
      mrp: previous?.final_selling_price,
      marginAmount: previous?.margin_amount,
      marginPercent: previous?.margin_percent,
      from: previous?.active_from,
      note: previous ? undefined : "No earlier price",
    },
    {
      label: "New price (current)",
      landed: current?.landed_price,
      exGst: current?.unit_price,
      mrp: current?.final_selling_price,
      marginAmount: current?.margin_amount,
      marginPercent: current?.margin_percent,
      from: current?.active_from,
    },
    {
      label: "On average landed cost",
      landed: analysis.avg_landed_cost,
      exGst: current?.unit_price,
      mrp: current?.final_selling_price,
      marginAmount: analysis.avg_landed_margin_amount,
      marginPercent: analysis.avg_landed_margin_percent,
      from: null,
      note:
        analysis.avg_landed_basis === "grn"
          ? `GRN-weighted over ${analysis.grn_qty_received} units received`
          : "No GRN cost yet: current landed price used",
    },
  ];

  return (
    <div className="mt-3 pt-3 border-t border-slate-100">
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2">
        <div className="text-[11px] font-semibold text-slate-700">Average Landed Cost &amp; Price Change</div>
        <div className="flex flex-wrap gap-3 text-[11px] text-slate-600">
          {analysis.selling_price_change != null && (
            <span>
              MRP change:{" "}
              <strong className={analysis.selling_price_change >= 0 ? "text-emerald-700" : "text-red-600"}>
                {analysis.selling_price_change >= 0 ? "+" : ""}
                {money(analysis.selling_price_change)} ({pct(analysis.selling_price_change_percent)})
              </strong>
              {previous?.changed_on ? ` on ${dmy(previous.changed_on)}` : ""}
            </span>
          )}
          {analysis.landed_cost_change != null && (
            <span>
              Landed cost change:{" "}
              <strong>
                {analysis.landed_cost_change >= 0 ? "+" : ""}
                {money(analysis.landed_cost_change)}
              </strong>
            </span>
          )}
          {analysis.margin_change_points != null && (
            <span>
              Margin change:{" "}
              <strong className={analysis.margin_change_points >= 0 ? "text-emerald-700" : "text-red-600"}>
                {analysis.margin_change_points >= 0 ? "+" : ""}
                {analysis.margin_change_points.toFixed(2)} pts
              </strong>
            </span>
          )}
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-xs border-collapse">
          <thead>
            <tr className="bg-slate-50 text-slate-600 text-[10px] uppercase tracking-wider">
              <th className="py-1.5 px-2 text-left">Basis</th>
              <th className="py-1.5 px-2 text-right">Landed Cost</th>
              <th className="py-1.5 px-2 text-right">Selling Price (excl. GST)</th>
              <th className="py-1.5 px-2 text-right">MRP (incl. GST)</th>
              <th className="py-1.5 px-2 text-right">Margin ₹</th>
              <th className="py-1.5 px-2 text-right">Margin %</th>
              <th className="py-1.5 px-2 text-left">Effective From</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((row) => (
              <tr key={row.label}>
                <td className="py-1.5 px-2 text-slate-700">
                  <div className="font-medium">{row.label}</div>
                  {row.note && <div className="text-[10px] text-slate-400">{row.note}</div>}
                </td>
                <td className="py-1.5 px-2 text-right">{money(row.landed)}</td>
                <td className="py-1.5 px-2 text-right">{money(row.exGst)}</td>
                <td className="py-1.5 px-2 text-right">{money(row.mrp)}</td>
                <td className={`py-1.5 px-2 text-right ${tone(row.marginPercent)}`}>{money(row.marginAmount)}</td>
                <td className={`py-1.5 px-2 text-right font-semibold ${tone(row.marginPercent)}`}>
                  {pct(row.marginPercent)}
                </td>
                <td className="py-1.5 px-2 text-slate-500">{dmy(row.from)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-1.5 text-[10px] text-slate-400">
        Margin % = (selling price excl. GST − cost) ÷ selling price excl. GST. Average landed cost = PO rate plus allocated
        extra cost, weighted by quantity received in posted GRNs, plus the current operational cost.
      </p>
    </div>
  );
}
