"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { apiFetch } from "@/lib/apiFetch";
import {
  TAG_FIELDS,
  TAG_PRESETS,
  normalizeProductTagSettings,
  presetById,
  rowWidthMm,
  type ProductTagItem,
  type ProductTagSettings,
  type TagFieldKey,
} from "@/lib/productTags";
import { buildTagDocument, MAX_TAGS_PER_RUN } from "./tagDocument";

export type ProductTagSource = {
  variantIds?: number[];
  productIds?: number[];
  grnId?: number;
};

type ProductTagPrintModalProps = {
  open: boolean;
  onClose: () => void;
  company: string;
  source: ProductTagSource;
  title?: string;
};

/**
 * Print window for product price tags. The wrapper mounts a fresh dialog each
 * time it opens, so no state carries over between print runs.
 */
export default function ProductTagPrintModal(props: ProductTagPrintModalProps) {
  if (!props.open || typeof document === "undefined") return null;
  return createPortal(<TagPrintDialog {...props} />, document.body);
}

const inputCls = "w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm text-gray-800";
const labelCls = "flex flex-col gap-1 text-xs font-medium text-gray-600";

function TagPrintDialog({ onClose, company, source, title }: ProductTagPrintModalProps) {
  const [settings, setSettings] = useState<ProductTagSettings | null>(null);
  const [items, setItems] = useState<ProductTagItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ProductTagItem[]>([]);
  const [overflowCount, setOverflowCount] = useState(0);
  const previewRef = useRef<HTMLIFrameElement | null>(null);

  const sourceKey = JSON.stringify(source);
  useEffect(() => {
    let active = true;
    const src = JSON.parse(sourceKey) as ProductTagSource;
    const body = src.grnId
      ? { grn_id: src.grnId }
      : src.variantIds?.length
        ? { variant_ids: src.variantIds }
        : src.productIds?.length
          ? { product_ids: src.productIds }
          : null;
    Promise.all([
      apiFetch(`/api/${company}/product-tags/settings`, company).then((r) => r.json()),
      body
        ? apiFetch(`/api/${company}/product-tags`, company, { method: "POST", body: JSON.stringify(body) }).then((r) => r.json())
        : Promise.resolve({ success: true, items: [] }),
    ])
      .then(([settingsRes, itemsRes]) => {
        if (!active) return;
        setSettings(normalizeProductTagSettings(settingsRes?.settings));
        if (!settingsRes?.saved) setNotice("Layout not saved yet: defaults are prefilled from your company details.");
        if (!itemsRes?.success) setError(itemsRes?.error || "Could not load products for tags.");
        setItems(Array.isArray(itemsRes?.items) ? itemsRes.items : []);
      })
      .catch(() => active && setError("Could not load tag data."))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [company, sourceKey]);

  // Product search for adding more items
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) return;
    let active = true;
    const timer = setTimeout(() => {
      apiFetch(`/api/${company}/product-tags?q=${encodeURIComponent(q)}`, company)
        .then((r) => r.json())
        .then((data) => active && setResults(Array.isArray(data?.items) ? data.items : []))
        .catch(() => active && setResults([]));
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [company, query]);
  const visibleResults = query.trim().length >= 2 ? results : [];

  const preview = useMemo(
    () => (settings ? buildTagDocument(items, settings, "preview") : null),
    [items, settings]
  );

  const update = (patch: Partial<ProductTagSettings>) =>
    setSettings((prev) => (prev ? normalizeProductTagSettings({ ...prev, ...patch }) : prev));
  const setField = (key: TagFieldKey, value: boolean) =>
    setSettings((prev) => (prev ? { ...prev, fields: { ...prev.fields, [key]: value } } : prev));
  const choosePreset = (id: string) => {
    const p = presetById(id);
    setSettings((prev) =>
      prev
        ? normalizeProductTagSettings({
            ...prev,
            presetId: p.id,
            pageWidthMm: p.pageWidthMm,
            labelWidthMm: p.labelWidthMm,
            labelHeightMm: p.labelHeightMm,
            columns: p.columns,
            columnGapMm: p.columnGapMm,
            rowGapMm: p.rowGapMm,
            sideMarginMm: p.sideMarginMm,
          })
        : prev
    );
  };

  const setCopies = (variantId: number, copies: number) =>
    setItems((prev) =>
      prev.map((it) => (it.variant_id === variantId ? { ...it, copies: Math.max(1, Math.min(9999, Math.round(copies) || 1)) } : it))
    );
  const removeItem = (variantId: number) => setItems((prev) => prev.filter((it) => it.variant_id !== variantId));
  const addItem = (item: ProductTagItem) => {
    setItems((prev) =>
      prev.some((it) => it.variant_id === item.variant_id)
        ? prev.map((it) => (it.variant_id === item.variant_id ? { ...it, copies: it.copies + 1 } : it))
        : [...prev, { ...item, copies: 1 }]
    );
    setQuery("");
  };

  const saveLayout = async () => {
    if (!settings) return;
    setSaving(true);
    setError("");
    try {
      const res = await apiFetch(`/api/${company}/product-tags/settings`, company, {
        method: "PUT",
        body: JSON.stringify({ settings }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) throw new Error(data?.error || "Could not save the layout.");
      setNotice("Layout saved for everyone in this store.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the layout.");
    } finally {
      setSaving(false);
    }
  };

  const checkOverflow = () => {
    const doc = previewRef.current?.contentDocument;
    if (!doc) return;
    let count = 0;
    doc.querySelectorAll<HTMLElement>(".tag").forEach((el) => {
      const over = el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
      el.classList.toggle("overflow", over);
      if (over) count += 1;
    });
    setOverflowCount(count);
  };

  const print = () => {
    if (!settings || !items.length) return;
    const { html } = buildTagDocument(items, settings, "print");
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
    document.body.appendChild(frame);
    frame.onload = () => {
      const win = frame.contentWindow;
      if (!win) return;
      win.focus();
      win.print();
      setTimeout(() => frame.remove(), 1500);
    };
    frame.srcdoc = html;
  };

  const info = preview?.info;
  const rowFits = settings ? rowWidthMm(settings) <= settings.pageWidthMm + 0.01 || settings.presetId === "a4-24" : true;

  return (
    <div className="fixed inset-0 z-[100003] flex items-center justify-center bg-black/40 p-4">
      <div className="flex h-[92vh] w-[1280px] max-w-full flex-col overflow-hidden rounded-xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b bg-gray-50 px-5 py-3">
          <div>
            <h2 className="text-lg font-semibold text-gray-800">{title || "Print Product Tags"}</h2>
            <p className="text-xs text-gray-500">
              MRP shown is the current price incl. GST. Discounts are given at billing, not on the tag.
            </p>
          </div>
          <button type="button" onClick={onClose} className="text-xl text-gray-500 hover:text-black" aria-label="Close">
            ✕
          </button>
        </div>

        {loading || !settings ? (
          <div className="flex flex-1 items-center justify-center text-sm text-gray-500">Loading tag layout…</div>
        ) : (
          <div className="grid flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[340px_1fr]">
            {/* Layout settings */}
            <div className="space-y-4 overflow-y-auto border-r p-4">
              <label className={labelCls}>
                Label size
                <select className={inputCls} value={settings.presetId} onChange={(e) => choosePreset(e.target.value)}>
                  {TAG_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
              {settings.presetId === "custom" && (
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      ["pageWidthMm", "Roll width (mm)"],
                      ["labelWidthMm", "Label width (mm)"],
                      ["labelHeightMm", "Label height (mm)"],
                      ["columns", "Labels across"],
                      ["columnGapMm", "Gap across (mm)"],
                      ["sideMarginMm", "Side margin (mm)"],
                    ] as Array<[keyof ProductTagSettings, string]>
                  ).map(([key, label]) => (
                    <label key={key} className={labelCls}>
                      {label}
                      <input
                        type="number"
                        className={inputCls}
                        value={Number(settings[key])}
                        onChange={(e) => update({ [key]: Number(e.target.value) } as Partial<ProductTagSettings>)}
                      />
                    </label>
                  ))}
                </div>
              )}
              <div className="grid grid-cols-2 gap-2">
                <label className={labelCls}>
                  Printer resolution
                  <select
                    className={inputCls}
                    value={settings.printerDpi}
                    onChange={(e) => update({ printerDpi: Number(e.target.value) as 203 | 300 })}
                  >
                    <option value={203}>203 dpi</option>
                    <option value={300}>300 dpi</option>
                  </select>
                </label>
                <label className={labelCls}>
                  Barcode type
                  <select
                    className={inputCls}
                    value={settings.barcodeFormat}
                    onChange={(e) => update({ barcodeFormat: e.target.value as ProductTagSettings["barcodeFormat"] })}
                  >
                    <option value="auto">EAN-13 if valid, else Code 128</option>
                    <option value="code128">Always Code 128</option>
                  </select>
                </label>
              </div>

              <div>
                <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-gray-500">On the tag</div>
                <div className="grid grid-cols-1 gap-1">
                  {TAG_FIELDS.map((field) => (
                    <label key={field.key} className="flex items-center gap-2 text-sm text-gray-700">
                      <input
                        type="checkbox"
                        checked={settings.fields[field.key]}
                        onChange={(e) => setField(field.key, e.target.checked)}
                      />
                      {field.label}
                      {field.group === "legal" && <span className="text-[10px] text-amber-700">legal</span>}
                    </label>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">Legal details</div>
                <label className={labelCls}>
                  Declaration
                  <select
                    className={inputCls}
                    value={settings.makerLabel}
                    onChange={(e) => update({ makerLabel: e.target.value as ProductTagSettings["makerLabel"] })}
                  >
                    {["Marketed by", "Manufactured by", "Packed by", "Imported by"].map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
                <label className={labelCls}>
                  Name
                  <input className={inputCls} value={settings.makerName} onChange={(e) => update({ makerName: e.target.value })} />
                </label>
                <label className={labelCls}>
                  Address
                  <textarea
                    className={inputCls}
                    rows={2}
                    value={settings.makerAddress}
                    onChange={(e) => update({ makerAddress: e.target.value })}
                  />
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <label className={labelCls}>
                    Country of origin
                    <input
                      className={inputCls}
                      value={settings.countryOfOrigin}
                      onChange={(e) => update({ countryOfOrigin: e.target.value })}
                    />
                  </label>
                  <label className={labelCls}>
                    Net quantity
                    <input className={inputCls} value={settings.netQtyText} onChange={(e) => update({ netQtyText: e.target.value })} />
                  </label>
                </div>
                <label className={labelCls}>
                  Customer care
                  <input className={inputCls} value={settings.customerCare} onChange={(e) => update({ customerCare: e.target.value })} />
                </label>
                <label className={labelCls}>
                  Footer text
                  <input className={inputCls} value={settings.footerText} onChange={(e) => update({ footerText: e.target.value })} />
                </label>
              </div>

              <button
                type="button"
                onClick={saveLayout}
                disabled={saving}
                className="w-full rounded-md border border-blue-600 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-60"
              >
                {saving ? "Saving…" : "Save layout for this store"}
              </button>
            </div>

            {/* Items + preview */}
            <div className="flex flex-col overflow-hidden">
              <div className="space-y-2 border-b p-4">
                {error && <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}
                {notice && <div className="rounded-md bg-blue-50 px-3 py-2 text-xs text-blue-800">{notice}</div>}
                {!rowFits && (
                  <div className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
                    The labels across are wider than the roll. Reduce label width, gap or labels across.
                  </div>
                )}
                {info && (info.missingMrp > 0 || info.missingBarcode > 0 || info.barcodeTooLong > 0 || info.capped || overflowCount > 0) && (
                  <div className="space-y-0.5 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
                    {info.missingMrp > 0 && <div>{info.missingMrp} product(s) have no active price: MRP is left off their tag.</div>}
                    {info.missingBarcode > 0 && <div>{info.missingBarcode} product(s) have no barcode (or it can&apos;t be encoded).</div>}
                    {info.barcodeTooLong > 0 && (
                      <div>
                        {info.barcodeTooLong} barcode(s) are too long for this label width at {settings.printerDpi} dpi and may not scan.
                        Use a wider label or a shorter barcode.
                      </div>
                    )}
                    {overflowCount > 0 && (
                      <div>{overflowCount} tag(s) don&apos;t fit (red outline): use a taller label or hide some fields.</div>
                    )}
                    {info.capped && <div>Only the first {MAX_TAGS_PER_RUN} tags are included in one print run.</div>}
                  </div>
                )}

                <div className="relative">
                  <input
                    className={inputCls}
                    placeholder="Add product by name, SKU or barcode…"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                  {visibleResults.length > 0 && (
                    <div className="absolute z-10 mt-1 max-h-56 w-full overflow-y-auto rounded-md border bg-white shadow-lg">
                      {visibleResults.map((r) => (
                        <button
                          type="button"
                          key={r.variant_id}
                          onClick={() => addItem(r)}
                          className="block w-full px-3 py-1.5 text-left text-sm hover:bg-blue-50"
                        >
                          <span className="font-medium">{r.product_name}</span>{" "}
                          <span className="text-gray-500">
                            {[r.sku, r.color, r.size].filter(Boolean).join(" · ")}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="max-h-40 overflow-y-auto rounded-md border">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-gray-50 text-gray-600">
                      <tr>
                        <th className="px-2 py-1 text-left">Product</th>
                        <th className="px-2 py-1 text-left">SKU / Barcode</th>
                        <th className="px-2 py-1 text-right">MRP</th>
                        <th className="px-2 py-1 text-right">Copies</th>
                        <th className="px-2 py-1" />
                      </tr>
                    </thead>
                    <tbody>
                      {items.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="px-2 py-3 text-center text-gray-500">
                            No products yet. Search above to add.
                          </td>
                        </tr>
                      ) : (
                        items.map((it) => (
                          <tr key={it.variant_id} className="border-t">
                            <td className="px-2 py-1">
                              {it.product_name}
                              <span className="text-gray-500"> {[it.color, it.size].filter(Boolean).join(" · ")}</span>
                            </td>
                            <td className="px-2 py-1 font-mono">
                              {it.sku || "-"} / {it.barcode || <span className="text-red-600">no barcode</span>}
                            </td>
                            <td className="px-2 py-1 text-right">
                              {it.mrp != null ? `₹${it.mrp.toFixed(2)}` : <span className="text-red-600">no price</span>}
                            </td>
                            <td className="px-2 py-1 text-right">
                              <input
                                type="number"
                                min={1}
                                className="w-16 rounded border px-1 py-0.5 text-right"
                                value={it.copies}
                                onChange={(e) => setCopies(it.variant_id, Number(e.target.value))}
                              />
                            </td>
                            <td className="px-2 py-1 text-right">
                              <button type="button" onClick={() => removeItem(it.variant_id)} className="text-red-600 hover:underline">
                                Remove
                              </button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <iframe
                ref={previewRef}
                title="Tag preview"
                className="min-h-0 flex-1 bg-gray-200"
                srcDoc={preview?.html || ""}
                onLoad={checkOverflow}
              />

              <div className="flex items-center justify-between border-t bg-gray-50 px-4 py-3">
                <span className="text-sm text-gray-600">
                  {info?.totalTags || 0} tag(s) · {settings.labelWidthMm} × {settings.labelHeightMm} mm · {settings.printerDpi} dpi
                </span>
                <div className="flex gap-2">
                  <button type="button" onClick={onClose} className="rounded-md bg-gray-200 px-4 py-2 text-sm hover:bg-gray-300">
                    Close
                  </button>
                  <button
                    type="button"
                    onClick={print}
                    disabled={!items.length}
                    className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    Print tags
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
