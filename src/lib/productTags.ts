/**
 * Product price tags (labels): settings, presets and helpers shared by the
 * tag APIs and the print window. Client-safe (no server imports).
 *
 * Defaults follow the agreed spec: 104 mm thermal roll at 203 dpi, MRP
 * inclusive of GST (no discount on the label), legal declarations shown,
 * EAN-13 when the barcode is a valid EAN-13, Code 128 otherwise.
 */

export type TagPresetId =
  | "r104-50x38x2"
  | "r104-50x50x2"
  | "r104-50x25x2"
  | "r104-100x50"
  | "a4-24"
  | "custom";

export type TagPreset = {
  id: TagPresetId;
  label: string;
  media: "roll" | "a4";
  pageWidthMm: number;
  labelWidthMm: number;
  labelHeightMm: number;
  columns: number;
  columnGapMm: number;
  rowGapMm: number;
  sideMarginMm: number;
};

export const TAG_PRESETS: TagPreset[] = [
  { id: "r104-50x38x2", label: "104 mm roll · 2 across · 50 × 38 mm", media: "roll", pageWidthMm: 104, labelWidthMm: 50, labelHeightMm: 38, columns: 2, columnGapMm: 2, rowGapMm: 0, sideMarginMm: 1 },
  { id: "r104-50x50x2", label: "104 mm roll · 2 across · 50 × 50 mm", media: "roll", pageWidthMm: 104, labelWidthMm: 50, labelHeightMm: 50, columns: 2, columnGapMm: 2, rowGapMm: 0, sideMarginMm: 1 },
  { id: "r104-50x25x2", label: "104 mm roll · 2 across · 50 × 25 mm (compact)", media: "roll", pageWidthMm: 104, labelWidthMm: 50, labelHeightMm: 25, columns: 2, columnGapMm: 2, rowGapMm: 0, sideMarginMm: 1 },
  { id: "r104-100x50", label: "104 mm roll · 1 across · 100 × 50 mm", media: "roll", pageWidthMm: 104, labelWidthMm: 100, labelHeightMm: 50, columns: 1, columnGapMm: 0, rowGapMm: 0, sideMarginMm: 2 },
  { id: "a4-24", label: "A4 sheet · 24 labels (3 × 8) · 70 × 37 mm", media: "a4", pageWidthMm: 210, labelWidthMm: 70, labelHeightMm: 37, columns: 3, columnGapMm: 0, rowGapMm: 0, sideMarginMm: 0 },
  { id: "custom", label: "Custom size", media: "roll", pageWidthMm: 104, labelWidthMm: 50, labelHeightMm: 38, columns: 2, columnGapMm: 2, rowGapMm: 0, sideMarginMm: 1 },
];

export type TagFieldKey =
  | "productName"
  | "colorSize"
  | "productCode"
  | "sku"
  | "mrp"
  | "barcode"
  | "barcodeText"
  | "hsn"
  | "netQty"
  | "packedMonth"
  | "maker"
  | "countryOfOrigin"
  | "customerCare"
  | "footer";

export const TAG_FIELDS: Array<{ key: TagFieldKey; label: string; group: "product" | "legal" }> = [
  { key: "productName", label: "Product name", group: "product" },
  { key: "colorSize", label: "Colour / size", group: "product" },
  { key: "productCode", label: "Product code", group: "product" },
  { key: "sku", label: "SKU", group: "product" },
  { key: "mrp", label: "MRP (incl. of all taxes)", group: "product" },
  { key: "barcode", label: "Barcode", group: "product" },
  { key: "barcodeText", label: "Barcode number", group: "product" },
  { key: "hsn", label: "HSN code", group: "product" },
  { key: "netQty", label: "Net quantity", group: "legal" },
  { key: "packedMonth", label: "Month & year of packing", group: "legal" },
  { key: "maker", label: "Marketed / manufactured by (name & address)", group: "legal" },
  { key: "countryOfOrigin", label: "Country of origin", group: "legal" },
  { key: "customerCare", label: "Customer care", group: "legal" },
  { key: "footer", label: "Footer text", group: "legal" },
];

export type ProductTagSettings = {
  presetId: TagPresetId;
  pageWidthMm: number;
  labelWidthMm: number;
  labelHeightMm: number;
  columns: number;
  columnGapMm: number;
  rowGapMm: number;
  sideMarginMm: number;
  printerDpi: 203 | 300;
  barcodeFormat: "auto" | "code128";
  fields: Record<TagFieldKey, boolean>;
  makerLabel: "Marketed by" | "Manufactured by" | "Packed by" | "Imported by";
  makerName: string;
  makerAddress: string;
  countryOfOrigin: string;
  customerCare: string;
  netQtyText: string;
  footerText: string;
  currencySymbol: string;
};

export const DEFAULT_TAG_FIELDS: Record<TagFieldKey, boolean> = {
  productName: true,
  colorSize: true,
  productCode: false,
  sku: true,
  mrp: true,
  barcode: true,
  barcodeText: true,
  hsn: false,
  netQty: true,
  packedMonth: true,
  maker: true,
  countryOfOrigin: true,
  customerCare: true,
  footer: false,
};

export function presetById(id: string | null | undefined): TagPreset {
  return TAG_PRESETS.find((p) => p.id === id) || TAG_PRESETS[0];
}

export function defaultProductTagSettings(): ProductTagSettings {
  const p = TAG_PRESETS[0];
  return {
    presetId: p.id,
    pageWidthMm: p.pageWidthMm,
    labelWidthMm: p.labelWidthMm,
    labelHeightMm: p.labelHeightMm,
    columns: p.columns,
    columnGapMm: p.columnGapMm,
    rowGapMm: p.rowGapMm,
    sideMarginMm: p.sideMarginMm,
    printerDpi: 203,
    barcodeFormat: "auto",
    fields: { ...DEFAULT_TAG_FIELDS },
    makerLabel: "Marketed by",
    makerName: "",
    makerAddress: "",
    countryOfOrigin: "India",
    customerCare: "",
    netQtyText: "1 N",
    footerText: "",
    currencySymbol: "₹",
  };
}

const num = (value: unknown, fallback: number, min: number, max: number) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};
const str = (value: unknown, fallback = "", max = 300) =>
  typeof value === "string" ? value.slice(0, max) : fallback;

/** Clamp and fill any partial/unknown settings object into a valid one. */
export function normalizeProductTagSettings(input: unknown): ProductTagSettings {
  const d = defaultProductTagSettings();
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const preset = presetById(str(raw.presetId, d.presetId));
  const isCustom = preset.id === "custom";
  const pick = (key: keyof TagPreset & keyof ProductTagSettings, min: number, max: number) =>
    isCustom ? num(raw[key], preset[key] as number, min, max) : (preset[key] as number);
  const rawFields = (raw.fields && typeof raw.fields === "object" ? raw.fields : {}) as Record<string, unknown>;
  const fields = { ...d.fields };
  (Object.keys(fields) as TagFieldKey[]).forEach((k) => {
    if (typeof rawFields[k] === "boolean") fields[k] = rawFields[k] as boolean;
  });
  const makerLabels: ProductTagSettings["makerLabel"][] = ["Marketed by", "Manufactured by", "Packed by", "Imported by"];
  return {
    presetId: preset.id,
    pageWidthMm: pick("pageWidthMm", 20, 230),
    labelWidthMm: pick("labelWidthMm", 15, 210),
    labelHeightMm: pick("labelHeightMm", 10, 300),
    columns: Math.round(pick("columns", 1, 6)),
    columnGapMm: pick("columnGapMm", 0, 20),
    rowGapMm: pick("rowGapMm", 0, 20),
    sideMarginMm: pick("sideMarginMm", 0, 20),
    printerDpi: Number(raw.printerDpi) === 300 ? 300 : 203,
    barcodeFormat: raw.barcodeFormat === "code128" ? "code128" : "auto",
    fields,
    makerLabel: makerLabels.includes(raw.makerLabel as ProductTagSettings["makerLabel"])
      ? (raw.makerLabel as ProductTagSettings["makerLabel"])
      : d.makerLabel,
    makerName: str(raw.makerName, d.makerName, 120),
    makerAddress: str(raw.makerAddress, d.makerAddress, 300),
    countryOfOrigin: str(raw.countryOfOrigin, d.countryOfOrigin, 60),
    customerCare: str(raw.customerCare, d.customerCare, 160),
    netQtyText: str(raw.netQtyText, d.netQtyText, 30),
    footerText: str(raw.footerText, d.footerText, 120),
    currencySymbol: str(raw.currencySymbol, d.currencySymbol, 4) || d.currencySymbol,
  };
}

/** Width of the printable row: columns × label width + gaps + side margins. */
export function rowWidthMm(s: Pick<ProductTagSettings, "columns" | "labelWidthMm" | "columnGapMm" | "sideMarginMm">) {
  return s.columns * s.labelWidthMm + (s.columns - 1) * s.columnGapMm + 2 * s.sideMarginMm;
}

export function isValidEan13(code: string | null | undefined): boolean {
  const value = String(code || "").trim();
  if (!/^\d{13}$/.test(value)) return false;
  const digits = value.split("").map(Number);
  const sum = digits.slice(0, 12).reduce((acc, d, i) => acc + d * (i % 2 === 0 ? 1 : 3), 0);
  return (10 - (sum % 10)) % 10 === digits[12];
}

export function barcodeFormatFor(code: string, setting: ProductTagSettings["barcodeFormat"]): "EAN13" | "CODE128" {
  return setting === "auto" && isValidEan13(code) ? "EAN13" : "CODE128";
}

/** One printer dot in mm (203 dpi ≈ 0.125 mm). */
export function dotMm(dpi: number) {
  return 25.4 / dpi;
}

export type ProductTagItem = {
  variant_id: number;
  product_id: number;
  product_name: string;
  product_code: string | null;
  sku: string | null;
  barcode: string | null;
  color: string | null;
  size: string | null;
  hsn_code: string | null;
  mrp: number | null; // active final selling price, incl. GST
  packed_on: string | null; // YYYY-MM-DD (GRN date when printing from a GRN)
  copies: number;
};

export function packedMonthText(dateIso: string | null | undefined, now: Date = new Date()) {
  let d = now;
  if (dateIso) {
    const [y, m] = dateIso.split("-").map(Number);
    if (y && m) d = new Date(y, m - 1, 1);
  }
  return `${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}`;
}

export function formatMrp(value: number, symbol = "₹") {
  return `${symbol}${Number(value).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
