"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/apiFetch";
import {
  ECOM_REFUND_MODE_LABELS,
  POS_REFUND_MODE_LABELS,
  normalizeRefundPolicy,
  type EcomRefundMode,
  type PosRefundMode,
  type RefundPolicy,
} from "@/lib/refundPolicy";

/** Settings: refund business decision for POS and the online store. */
export default function RefundPolicyCard({ company }: { company: string }) {
  const [policy, setPolicy] = useState<RefundPolicy | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!company) return;
    let active = true;
    apiFetch(`/api/${company}/refund-policy`, company)
      .then((res) => res.json())
      .then((data) => {
        if (!active) return;
        if (!data?.success) setError(data?.error || "Could not load the refund policy.");
        setPolicy(normalizeRefundPolicy(data?.policy));
      })
      .catch(() => active && setError("Could not load the refund policy."));
    return () => {
      active = false;
    };
  }, [company]);

  const save = async () => {
    if (!policy) return;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const res = await apiFetch(`/api/${company}/refund-policy`, company, {
        method: "PUT",
        body: JSON.stringify({ policy }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) throw new Error(data?.error || "Could not save.");
      setMessage("Refund policy saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="bg-white rounded-2xl p-6 shadow-sm border border-gray-200">
      <h2 className="text-xl font-bold text-gray-900 mb-1">Refund Policy</h2>
      <p className="text-sm text-gray-500 mb-4">
        Decides what happens when returned items are worth more than what the customer buys in exchange. If the new
        items cost more, the customer always pays the balance.
      </p>
      {!policy ? (
        <p className="text-sm text-gray-500">{error || "Loading…"}</p>
      ) : (
        <div className="space-y-5">
          <div>
            <div className="text-sm font-semibold text-gray-800 mb-2">In store (POS)</div>
            {(Object.keys(POS_REFUND_MODE_LABELS) as PosRefundMode[]).map((mode) => (
              <label key={mode} className="flex items-start gap-2 text-sm text-gray-700 mb-1">
                <input
                  type="radio"
                  className="mt-1"
                  checked={policy.posMode === mode}
                  onChange={() => setPolicy({ ...policy, posMode: mode })}
                />
                {POS_REFUND_MODE_LABELS[mode]}
              </label>
            ))}
          </div>
          <div>
            <div className="text-sm font-semibold text-gray-800 mb-2">Online store</div>
            {(Object.keys(ECOM_REFUND_MODE_LABELS) as EcomRefundMode[]).map((mode) => (
              <label key={mode} className="flex items-start gap-2 text-sm text-gray-700 mb-1">
                <input
                  type="radio"
                  className="mt-1"
                  checked={policy.ecomMode === mode}
                  onChange={() => setPolicy({ ...policy, ecomMode: mode })}
                />
                {ECOM_REFUND_MODE_LABELS[mode]}
              </label>
            ))}
          </div>
          <label className="flex flex-col gap-1 text-sm font-medium text-gray-700">
            Return policy text (printed on return and credit note bills)
            <textarea
              rows={3}
              maxLength={500}
              value={policy.returnPolicyText}
              onChange={(e) => setPolicy({ ...policy, returnPolicyText: e.target.value })}
              className="rounded-lg border border-gray-300 px-3 py-2 text-sm font-normal"
              placeholder="e.g. Exchange within 7 days with bill and tags intact. No exchange on innerwear."
            />
          </label>
          <p className="text-xs text-gray-500">
            Every return gets a credit note number. Credit notes are listed in Reports → Credit Note Report, separate
            from sales.
          </p>
          {error && <p className="text-sm text-red-600">{error}</p>}
          {message && <p className="text-sm text-green-700">{message}</p>}
          <button
            type="button"
            onClick={save}
            disabled={saving}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
          >
            {saving ? "Saving…" : "Save refund policy"}
          </button>
        </div>
      )}
    </section>
  );
}
