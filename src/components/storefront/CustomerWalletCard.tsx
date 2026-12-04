"use client";

import { useEffect, useState } from "react";
import { WALLET_SOURCE_LABELS } from "@/lib/refundPolicy";

type Entry = {
  id: number;
  entry_type: "credit" | "debit";
  amount: number;
  source: string;
  note: string | null;
  created_at: string;
};

/** Shopper account: store credit (wallet) balance from returns, usable in store. */
export default function CustomerWalletCard({ company }: { company: string }) {
  const [data, setData] = useState<{ balance: number; history: Entry[] } | null>(null);

  useEffect(() => {
    if (!company) return;
    let active = true;
    fetch(`/api/${company}/ecom/customer/wallet`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (active && json?.success) setData({ balance: Number(json.balance || 0), history: json.history || [] });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [company]);

  if (!data || (data.balance <= 0 && data.history.length === 0)) return null;

  return (
    <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-sm font-bold text-slate-900">Store Credit</h2>
          <p className="text-xs text-slate-500">From returns. Use it at our store with your registered mobile number.</p>
        </div>
        <div className="text-xl font-bold text-emerald-700">₹{data.balance.toFixed(2)}</div>
      </div>
      {data.history.length > 0 && (
        <ul className="mt-3 divide-y divide-slate-100 text-xs">
          {data.history.slice(0, 5).map((h) => (
            <li key={h.id} className="flex justify-between py-1.5">
              <span className="text-slate-600">
                {WALLET_SOURCE_LABELS[h.source] || h.source}
                {h.note ? <span className="text-slate-400"> · {h.note}</span> : null}
              </span>
              <span className={h.entry_type === "credit" ? "text-emerald-700" : "text-slate-700"}>
                {h.entry_type === "credit" ? "+" : "−"}₹{Number(h.amount).toFixed(2)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
