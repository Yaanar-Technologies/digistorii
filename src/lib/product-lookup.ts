export const PRODUCT_LOOKUP_COLUMNS = [
  "code",
  "sku",
  "color",
  "name",
  "description",
  "category",
  "current_stock",
  "last_grn",
  "created_on",
] as const;

export const PRODUCT_LOOKUP_COLUMN_LABELS: Record<(typeof PRODUCT_LOOKUP_COLUMNS)[number], string> = {
  code: "Product Code",
  sku: "SKU",
  color: "Color",
  name: "Name",
  description: "Description",
  category: "Category",
  current_stock: "On Hand",
  last_grn: "Last GRN",
  created_on: "Created On",
};

export type ProductLookupItem = {
  id: number;
  variant_id: number;
  product_id: number;
  code: string;
  product_code: string;
  sku: string;
  color: string | null;
  name: string;
  description: string | null;
  category_name: string | null;
  category: string | null;
  current_stock?: number | null;
  selling_price?: number | null;
  type?: "finished_good" | "raw_material" | "other" | null;
  source?: "own" | "vendor" | null;
  uom?: string | null;
  uom_code?: string | null;
  uom_name?: string | null;
  hsn_code?: string | null;
  barcode?: string | null;
  last_price_this_supplier?: number | null;
  lowest_price_overall?: number | null;
  lowest_price_supplier_name?: string | null;
  lowest_price_date?: string | null;
  new_stock_date?: string | null;
  created_on?: string | null;
  /** Latest posted purchase GRN for this variant (null when never received via GRN). */
  last_grn_id?: number | null;
  last_grn_no?: string | null;
  /** YYYY-MM-DD */
  last_grn_date?: string | null;
  last_grn_supplier_id?: number | string | null;
  last_grn_supplier?: string | null;
  last_grn_qty?: number | string | null;
};

export type ProductLookupSort = "" | "grn_desc" | "stock_in_desc" | "created_desc" | "stock_asc";

export const PRODUCT_LOOKUP_SORT_OPTIONS: Array<{ value: ProductLookupSort; label: string }> = [
  { value: "", label: "Default order" },
  { value: "grn_desc", label: "Newest GRN first" },
  { value: "stock_in_desc", label: "Newest stock-in first" },
  { value: "created_desc", label: "Newest product first" },
  { value: "stock_asc", label: "Lowest stock first" },
];

export const PRODUCT_LOOKUP_GRN_WINDOWS = [
  { value: "", label: "Any time" },
  { value: "7", label: "GRN in last 7 days" },
  { value: "30", label: "GRN in last 30 days" },
  { value: "90", label: "GRN in last 90 days" },
  { value: "none", label: "No GRN yet" },
] as const;
