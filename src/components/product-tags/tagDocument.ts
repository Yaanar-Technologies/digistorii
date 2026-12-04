import JsBarcode from "jsbarcode";
import {
  barcodeFormatFor,
  dotMm,
  formatMrp,
  packedMonthText,
  rowWidthMm,
  type ProductTagItem,
  type ProductTagSettings,
} from "@/lib/productTags";

/** Hard cap on labels per print run, so a wrong GRN quantity can't freeze the browser. */
export const MAX_TAGS_PER_RUN = 3000;

const esc = (value: unknown) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

export type BarcodeResult = {
  svg: string;
  format: "EAN13" | "CODE128" | null;
  /** The code needs more width than the label has at one printer dot per bar: may not scan. */
  tooLong: boolean;
};

/**
 * Draw a barcode as SVG whose bar widths are whole printer dots, so thermal
 * printers reproduce every bar at the same width (fractional widths get rounded
 * unevenly and the code stops scanning).
 */
export function barcodeSvg(
  code: string,
  settings: ProductTagSettings,
  maxWidthMm: number,
  heightMm: number
): BarcodeResult {
  const value = String(code || "").trim();
  if (!value || typeof document === "undefined") return { svg: "", format: null, tooLong: false };
  let format = barcodeFormatFor(value, settings.barcodeFormat);
  const draw = (fmt: "EAN13" | "CODE128") => {
    const el = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    JsBarcode(el, value, { format: fmt, width: 1, height: 100, displayValue: false, margin: 0, flat: true });
    return el;
  };
  let el: SVGSVGElement;
  try {
    el = draw(format);
  } catch {
    try {
      format = "CODE128";
      el = draw(format);
    } catch {
      return { svg: "", format: null, tooLong: false };
    }
  }
  const modules = Math.round(parseFloat(el.getAttribute("width") || "0"));
  if (!modules) return { svg: "", format: null, tooLong: false };
  const dot = dotMm(settings.printerDpi);
  const availableDots = Math.floor(maxWidthMm / dot);
  const dotsPerModule = Math.floor(availableDots / modules);
  const tooLong = dotsPerModule < 1;
  const widthMm = tooLong ? maxWidthMm : modules * dotsPerModule * dot;
  el.setAttribute("viewBox", `0 0 ${modules} 100`);
  el.setAttribute("width", `${widthMm.toFixed(4)}mm`);
  el.setAttribute("height", `${heightMm.toFixed(2)}mm`);
  el.setAttribute("preserveAspectRatio", "none");
  el.setAttribute("shape-rendering", "crispEdges");
  el.removeAttribute("style");
  return { svg: el.outerHTML, format, tooLong };
}

export type TagRunInfo = {
  totalTags: number;
  capped: boolean;
  missingMrp: number;
  missingBarcode: number;
  barcodeTooLong: number;
};

function tagHtml(item: ProductTagItem, s: ProductTagSettings, barcode: BarcodeResult) {
  const f = s.fields;
  const small = s.labelHeightMm < 30;
  const lines: string[] = [];
  if (f.productName) lines.push(`<div class="name">${esc(item.product_name)}</div>`);
  const colorSize = [item.color, item.size ? `Size ${item.size}` : ""].filter(Boolean).join(" · ");
  if (f.colorSize && colorSize) lines.push(`<div class="meta">${esc(colorSize)}</div>`);
  const codes = [f.productCode ? item.product_code : "", f.sku ? item.sku : ""].filter(Boolean).join(" · ");
  if (codes) lines.push(`<div class="meta mono">${esc(codes)}</div>`);
  if (f.mrp && item.mrp != null) {
    lines.push(
      `<div class="mrp"><span class="mrp-l">MRP</span> <b>${esc(formatMrp(item.mrp, s.currencySymbol))}</b>` +
        `<span class="incl">(Incl. of all taxes)</span></div>`
    );
  }
  if (f.barcode && barcode.svg) lines.push(`<div class="bc">${barcode.svg}</div>`);
  if (f.barcodeText && item.barcode) lines.push(`<div class="bc-text mono">${esc(item.barcode)}</div>`);

  const legal: string[] = [];
  const row1 = [
    f.netQty && s.netQtyText ? `Net Qty: ${esc(s.netQtyText)}` : "",
    f.packedMonth ? `Pkd: ${packedMonthText(item.packed_on)}` : "",
    f.hsn && item.hsn_code ? `HSN: ${esc(item.hsn_code)}` : "",
  ].filter(Boolean);
  if (row1.length) legal.push(`<div>${row1.join(" · ")}</div>`);
  if (f.maker && (s.makerName || s.makerAddress)) {
    legal.push(
      `<div>${esc(s.makerLabel)}: ${esc([s.makerName, s.makerAddress].filter(Boolean).join(", "))}</div>`
    );
  }
  const row3 = [
    f.countryOfOrigin && s.countryOfOrigin ? `Country of origin: ${esc(s.countryOfOrigin)}` : "",
    f.customerCare && s.customerCare ? `Customer care: ${esc(s.customerCare)}` : "",
  ].filter(Boolean);
  if (row3.length) legal.push(`<div>${row3.join(" · ")}</div>`);
  if (f.footer && s.footerText) legal.push(`<div>${esc(s.footerText)}</div>`);
  if (legal.length) lines.push(`<div class="legal${small ? " legal-sm" : ""}">${legal.join("")}</div>`);

  return `<div class="tag">${lines.join("")}</div>`;
}

/**
 * Full HTML document for the print run. "preview" adds a grey desk and dashed
 * label outlines; "print" is exactly what goes to the printer.
 */
export function buildTagDocument(
  items: ProductTagItem[],
  s: ProductTagSettings,
  mode: "print" | "preview"
): { html: string; info: TagRunInfo } {
  const pad = 1.2;
  const innerW = s.labelWidthMm - 2 * pad;
  const barcodeH = Math.min(14, Math.max(5, s.labelHeightMm * 0.24));
  const info: TagRunInfo = { totalTags: 0, capped: false, missingMrp: 0, missingBarcode: 0, barcodeTooLong: 0 };

  const tags: string[] = [];
  for (const item of items) {
    const bc = s.fields.barcode && item.barcode ? barcodeSvg(item.barcode, s, innerW, barcodeH) : { svg: "", format: null, tooLong: false };
    if (item.mrp == null) info.missingMrp += 1;
    if (!item.barcode || (s.fields.barcode && !bc.svg)) info.missingBarcode += 1;
    if (bc.tooLong) info.barcodeTooLong += 1;
    const html = tagHtml(item, s, bc);
    for (let i = 0; i < Math.max(1, item.copies); i += 1) {
      if (tags.length >= MAX_TAGS_PER_RUN) {
        info.capped = true;
        break;
      }
      tags.push(html);
    }
  }
  info.totalTags = tags.length;

  const isA4 = s.presetId === "a4-24";
  const pageW = isA4 ? 210 : s.pageWidthMm;
  const rowH = s.labelHeightMm + s.rowGapMm;
  const rowsPerPage = isA4 ? Math.max(1, Math.floor(297 / rowH)) : 1;
  const pageH = isA4 ? 297 : rowH;
  const topPad = isA4 ? Math.max(0, (297 - rowsPerPage * rowH) / 2) : 0;
  const usedW = rowWidthMm(s);
  const leftPad = Math.max(0, (pageW - usedW) / 2) + s.sideMarginMm;

  const rows: string[] = [];
  for (let i = 0; i < tags.length; i += s.columns) rows.push(`<div class="row">${tags.slice(i, i + s.columns).join("")}</div>`);
  const pages: string[] = [];
  for (let i = 0; i < rows.length; i += rowsPerPage) pages.push(`<div class="page">${rows.slice(i, i + rowsPerPage).join("")}</div>`);

  const base = s.labelHeightMm < 30 ? 5.6 : s.labelHeightMm < 45 ? 6.4 : 7.4;
  const css = `
    @page { size: ${pageW}mm ${pageH}mm; margin: 0; }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; }
    body { font-family: Arial, Helvetica, sans-serif; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .page { width: ${pageW}mm; height: ${pageH}mm; padding: ${topPad}mm 0 0 ${leftPad}mm; overflow: hidden; page-break-after: always; break-after: page; }
    .page:last-child { page-break-after: auto; break-after: auto; }
    .row { display: flex; gap: ${s.columnGapMm}mm; height: ${s.labelHeightMm}mm; margin-bottom: ${s.rowGapMm}mm; }
    .tag { width: ${s.labelWidthMm}mm; height: ${s.labelHeightMm}mm; padding: ${pad}mm; overflow: hidden; display: flex; flex-direction: column; align-items: center; text-align: center; gap: 0.25mm; }
    .name { font-weight: 700; font-size: ${base + 0.6}pt; line-height: 1.1; max-height: ${s.labelHeightMm < 30 ? 1 : 2}.2em; overflow: hidden; display: -webkit-box; -webkit-line-clamp: ${s.labelHeightMm < 30 ? 1 : 2}; -webkit-box-orient: vertical; width: 100%; }
    .meta { font-size: ${base - 0.4}pt; line-height: 1.1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; width: 100%; }
    .mono { font-family: "Courier New", monospace; }
    .mrp { font-size: ${base + 1.8}pt; line-height: 1.1; white-space: nowrap; }
    .mrp-l { font-size: ${base}pt; font-weight: 700; }
    .incl { display: block; font-size: ${Math.max(4.2, base - 1.8)}pt; font-weight: 400; }
    .bc { line-height: 0; flex: 0 0 auto; }
    .bc svg { display: block; }
    .bc-text { font-size: ${base - 0.6}pt; letter-spacing: 0.4pt; line-height: 1; }
    .legal { margin-top: auto; font-size: ${Math.max(4.2, base - 2)}pt; line-height: 1.12; width: 100%; }
    .legal-sm { font-size: 4.2pt; }
    ${
      mode === "preview"
        ? `body { background: #e5e7eb; padding: 12px; }
           .page { background: #fff; margin: 0 auto 10px; box-shadow: 0 1px 3px rgba(0,0,0,.25); }
           .tag { outline: 1px dashed #9ca3af; outline-offset: -0.5px; }
           .tag.overflow { outline: 2px solid #dc2626; }`
        : ""
    }
  `;
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Product tags</title><style>${css}</style></head><body>${
    pages.join("") || "<p style='font:12px Arial;padding:12px'>No tags to print.</p>"
  }</body></html>`;
  return { html, info };
}
