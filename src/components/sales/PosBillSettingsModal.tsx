"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { apiFetch } from "@/lib/apiFetch";
import { normalizePosBillSettings, type PosBillSettings } from "@/lib/posBillSettings";

type Props = {
  open: boolean;
  onClose: () => void;
  company: string;
};

/** POS bill customisation: titles and footer of sale / exchange / credit note slips. */
export default function PosBillSettingsModal(props: Props) {
  if (!props.open || typeof document === "undefined") return null;
  return createPortal(<Dialog {...props} />, document.body);
}

const inputCls = "w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm";
const labelCls = "flex flex-col gap-1 text-xs font-medium text-gray-600";

function Dialog({ onClose, company }: Props) {
  const [settings, setSettings] = useState<PosBillSettings | null>(null);
  const [policyText, setPolicyText] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    apiFetch(`/api/${company}/pos-bill-settings`, company)
      .then((res) => res.json())
      .then((data) => {
        if (!active) return;
        if (!data?.success) setError(data?.error || "Could not load bill settings.");
        setSettings(normalizePosBillSettings(data?.settings));
        setPolicyText(String(data?.returnPolicyText || ""));
      })
      .catch(() => active && setError("Could not load bill settings."));
    return () => {
      active = false;
    };
  }, [company]);

  const set = (patch: Partial<PosBillSettings>) => setSettings((prev) => (prev ? { ...prev, ...patch } : prev));

  const save = async () => {
    if (!settings) return;
    setSaving(true);
    setError("");
    try {
      const res = await apiFetch(`/api/${company}/pos-bill-settings`, company, {
        method: "PUT",
        body: JSON.stringify({ settings }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) throw new Error(data?.error || "Could not save.");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100003] flex items-center justify-center bg-black/40 p-4">
      <div className="w-[520px] max-w-full rounded-xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b px-5 py-3">
          <h2 className="text-base font-semibold text-gray-800">POS Bill Settings</h2>
          <button type="button" onClick={onClose} className="text-xl text-gray-500 hover:text-black" aria-label="Close">
            ✕
          </button>
        </div>
        {!settings ? (
          <div className="p-6 text-sm text-gray-500">{error || "Loading…"}</div>
        ) : (
          <div className="space-y-3 p-5">
            {error && <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}
            <div className="grid grid-cols-2 gap-3">
              <label className={labelCls}>
                Title on return-only bills
                <input className={inputCls} value={settings.creditNoteTitle} onChange={(e) => set({ creditNoteTitle: e.target.value })} />
              </label>
              <label className={labelCls}>
                Title on exchange bills
                <input className={inputCls} value={settings.exchangeTitle} onChange={(e) => set({ exchangeTitle: e.target.value })} />
              </label>
            </div>
            <label className="flex items-center gap-2 text-sm text-gray-700">
              <input type="checkbox" checked={settings.showReturnTax} onChange={(e) => set({ showReturnTax: e.target.checked })} />
              Show GST reversed on returned items
            </label>
            <label className="flex items-center gap-2 text-sm text-gray-700">
              <input type="checkbox" checked={settings.showSignatures} onChange={(e) => set({ showSignatures: e.target.checked })} />
              Signature lines on credit notes
            </label>
            <label className="flex items-center gap-2 text-sm text-gray-700">
              <input
                type="checkbox"
                checked={settings.showPolicyOnSaleBills}
                onChange={(e) => set({ showPolicyOnSaleBills: e.target.checked })}
              />
              Print the return policy on normal sale bills too
            </label>
            <div className="rounded-md bg-gray-50 px-3 py-2 text-xs text-gray-600">
              Return policy text (edit in Settings → Refund policy):{" "}
              <span className="text-gray-800">{policyText || "not set"}</span>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className={labelCls}>
                Footer line 1
                <input className={inputCls} value={settings.footerLine1} onChange={(e) => set({ footerLine1: e.target.value })} />
              </label>
              <label className={labelCls}>
                Footer line 2
                <input className={inputCls} value={settings.footerLine2} onChange={(e) => set({ footerLine2: e.target.value })} />
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={onClose} className="rounded-md bg-gray-200 px-4 py-2 text-sm hover:bg-gray-300">
                Cancel
              </button>
              <button
                type="button"
                onClick={save}
                disabled={saving}
                className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
              >
                {saving ? "Saving…" : "Save"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
