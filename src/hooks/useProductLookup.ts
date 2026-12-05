"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTenant } from "@/context/TenantContext";
import type { ProductLookupItem, ProductLookupSort } from "@/lib/product-lookup";
import { apiFetch } from "@/lib/apiFetch";

export type ProductLookupFilters = {
  search: string;
  type: string;
  category: string;
  source: string;
  /** Latest purchase GRN id ("" = any). */
  grnId?: string;
  /** Supplier of the latest GRN (supplier id or name, "" = any). */
  grnSupplier?: string;
  /** "" | "7" | "30" | "90" (days since latest GRN) | "none" (never received via GRN). */
  grnWindow?: string;
  sort?: ProductLookupSort;
};

export const EMPTY_PRODUCT_LOOKUP_FILTERS: ProductLookupFilters = {
  search: "",
  type: "",
  category: "",
  source: "",
  grnId: "",
  grnSupplier: "",
  grnWindow: "",
  sort: "",
};

function localIsoDate(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function supplierKey(item: ProductLookupItem) {
  if (item.last_grn_supplier_id != null && item.last_grn_supplier_id !== "") {
    return `id:${item.last_grn_supplier_id}`;
  }
  const name = String(item.last_grn_supplier || "").trim();
  return name ? `name:${name.toLowerCase()}` : "";
}

function timeValue(value?: string | null) {
  if (!value) return Number.NEGATIVE_INFINITY;
  const t = new Date(value).getTime();
  return Number.isFinite(t) ? t : Number.NEGATIVE_INFINITY;
}

/** Newest GRN first: GRN date, then GRN id; variants never received via GRN go last. */
export function compareByLatestGrn(a: ProductLookupItem, b: ProductLookupItem) {
  const da = a.last_grn_date || "";
  const db = b.last_grn_date || "";
  if (da !== db) {
    if (!da) return 1;
    if (!db) return -1;
    return da < db ? 1 : -1;
  }
  return Number(b.last_grn_id || 0) - Number(a.last_grn_id || 0);
}

/**
 * Shared filter + sort for the product lookup. The list keeps the API order
 * unless a sort is chosen (Array.prototype.sort is stable).
 */
export function applyProductLookupFilters(
  items: ProductLookupItem[],
  filters: ProductLookupFilters,
  today: Date = new Date()
) {
  const search = filters.search.trim().toLowerCase();
  const grnId = String(filters.grnId || "");
  const grnSupplier = String(filters.grnSupplier || "");
  const grnWindow = String(filters.grnWindow || "");
  let cutoff = "";
  if (grnWindow && grnWindow !== "none") {
    const days = Number(grnWindow);
    if (Number.isFinite(days) && days > 0) {
      const d = new Date(today);
      d.setDate(d.getDate() - days);
      cutoff = localIsoDate(d);
    }
  }

  const result = items.filter((item) => {
    const matchSearch = search
      ? `${item.sku} ${item.name} ${item.last_grn_no || ""}`.toLowerCase().includes(search)
      : true;
    const matchType = filters.type ? item.type === filters.type : true;
    const matchCategory = filters.category
      ? String(item.category_name || "") === filters.category
      : true;
    const matchSource = filters.source ? item.source === filters.source : true;
    const matchGrn = grnId ? String(item.last_grn_id ?? "") === grnId : true;
    const matchSupplier = grnSupplier ? supplierKey(item) === grnSupplier : true;
    let matchWindow = true;
    if (grnWindow === "none") matchWindow = !item.last_grn_id;
    else if (cutoff) matchWindow = Boolean(item.last_grn_date && item.last_grn_date >= cutoff);
    return (
      matchSearch && matchType && matchCategory && matchSource && matchGrn && matchSupplier && matchWindow
    );
  });

  switch (filters.sort) {
    case "grn_desc":
      result.sort(compareByLatestGrn);
      break;
    case "stock_in_desc":
      result.sort((a, b) => timeValue(b.new_stock_date) - timeValue(a.new_stock_date));
      break;
    case "created_desc":
      result.sort((a, b) => timeValue(b.created_on) - timeValue(a.created_on));
      break;
    case "stock_asc":
      result.sort((a, b) => Number(a.current_stock || 0) - Number(b.current_stock || 0));
      break;
    default:
      break;
  }
  return result;
}

export type GrnFilterOption = { value: string; label: string };

/** Distinct latest GRNs (newest first) and their suppliers, for the lookup's GRN filters. */
export function buildGrnFilterOptions(items: ProductLookupItem[]) {
  const grns = new Map<string, { item: ProductLookupItem; count: number }>();
  const suppliers = new Map<string, string>();
  for (const item of items) {
    if (item.last_grn_id) {
      const key = String(item.last_grn_id);
      const entry = grns.get(key);
      if (entry) entry.count += 1;
      else grns.set(key, { item, count: 1 });
    }
    const sKey = supplierKey(item);
    if (sKey && !suppliers.has(sKey)) {
      suppliers.set(sKey, String(item.last_grn_supplier || "Unknown supplier"));
    }
  }
  const grnOptions: GrnFilterOption[] = Array.from(grns.values())
    .sort((a, b) => compareByLatestGrn(a.item, b.item))
    .map(({ item, count }) => ({
      value: String(item.last_grn_id),
      label: [
        item.last_grn_no || `GRN #${item.last_grn_id}`,
        item.last_grn_date || "",
        item.last_grn_supplier || "",
        `${count} item${count === 1 ? "" : "s"}`,
      ]
        .filter(Boolean)
        .join(" · "),
    }));
  const supplierOptions: GrnFilterOption[] = Array.from(suppliers.entries())
    .map(([value, label]) => ({ value, label }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return { grnOptions, supplierOptions };
}

type UseProductLookupOptions = {
  enabled?: boolean;
  itemsPerPage?: number;
  module?: string;
  warehouseId?: string | number;
  lookupType?: string;
  supplierId?: string | number;
};

const DEFAULT_FILTERS: ProductLookupFilters = EMPTY_PRODUCT_LOOKUP_FILTERS;

export function useProductLookup(options: UseProductLookupOptions = {}) {
  const { company } = useTenant();
  const enabled = options.enabled ?? true;
  const itemsPerPage = options.itemsPerPage ?? 10;

  const [items, setItems] = useState<ProductLookupItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [filters, setFilters] = useState<ProductLookupFilters>(DEFAULT_FILTERS);
  const [page, setPage] = useState(1);

  const moduleParam = options.module ? `&module=${encodeURIComponent(options.module)}` : "";
  const warehouseParam = options.warehouseId ? `&warehouse_id=${encodeURIComponent(options.warehouseId)}` : "";
  const typeParam = options.lookupType ? options.lookupType : "lookup";
  const supplierParam = options.supplierId ? `&supplier_id=${encodeURIComponent(options.supplierId)}` : "";

  const resetFilters = useCallback(() => {
    setFilters(DEFAULT_FILTERS);
    setPage(1);
  }, []);

  const refresh = useCallback(async () => {
    if (!company) return;
    setLoading(true);
    setError("");
    try {
      const res = await apiFetch(
        `/api/product-lookup?type=${typeParam}${moduleParam}${warehouseParam}${supplierParam}&_t=${Date.now()}`,
        company,
        { cache: "no-store" }
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.message || "Failed to load products");
      }
      setItems(Array.isArray(data) ? data : data?.data || []);
    } catch (err: any) {
      setError(err?.message || "Failed to load products");
    } finally {
      setLoading(false);
    }
  }, [company, moduleParam, warehouseParam, typeParam, supplierParam]);

  useEffect(() => {
    if (!enabled || !company) return;
    let active = true;
    refresh().finally(() => {
      if (!active) return;
    });
    return () => {
      active = false;
    };
  }, [company, enabled, refresh]);

  const filteredItems = useMemo(() => applyProductLookupFilters(items, filters), [filters, items]);

  useEffect(() => {
    setPage(1);
  }, [
    filters.search,
    filters.type,
    filters.category,
    filters.source,
    filters.grnId,
    filters.grnSupplier,
    filters.grnWindow,
    filters.sort,
  ]);

  const totalPages = Math.max(1, Math.ceil(filteredItems.length / itemsPerPage));
  const currentPage = Math.min(page, totalPages);
  const paginatedItems = filteredItems.slice(
    (currentPage - 1) * itemsPerPage,
    currentPage * itemsPerPage
  );

  const categoryOptions = useMemo(() => {
    const map = new Map<string, string>();
    items.forEach((item) => {
      const value = String(item.category_name || "").trim();
      if (value) map.set(value, value);
    });
    return Array.from(map.entries()).map(([value, label]) => ({ value, label }));
  }, [items]);

  return {
    items,
    filteredItems,
    loading,
    error,
    filters,
    setFilters,
    page: currentPage,
    setPage,
    totalPages,
    itemsPerPage,
    paginatedItems,
    totalCount: filteredItems.length,
    categoryOptions,
    resetFilters,
    refresh,
  };
}

export function findProductByBarcodeOrCode(
  items: ProductLookupItem[],
  rawInput: string
): ProductLookupItem | undefined {
  const query = rawInput.trim();
  if (!query) return undefined;
  const lowerQuery = query.toLowerCase();

  return (
    items.find((item) => String(item.barcode || "").trim() === query) ||
    items.find((item) => String(item.barcode || "").trim().toLowerCase() === lowerQuery) ||
    items.find(
      (item) =>
        String(item.sku || "").trim().toLowerCase() === lowerQuery ||
        String(item.code || item.product_code || "").trim().toLowerCase() === lowerQuery
    )
  );
}

export function paginateLookupSelectedFirst(
  filteredItems: ProductLookupItem[],
  isSelected: (item: ProductLookupItem) => boolean,
  page: number,
  itemsPerPage: number,
  scanOrder: string[] = []
) {
  const selected: ProductLookupItem[] = [];
  const unselected: ProductLookupItem[] = [];
  for (const item of filteredItems) {
    if (isSelected(item)) selected.push(item);
    else unselected.push(item);
  }

  if (scanOrder.length > 0 && selected.length > 1) {
    const rank = new Map<string, number>();
    scanOrder.forEach((id, idx) => rank.set(String(id), idx));
    selected.sort((a, b) => {
      const ra = rank.get(String(a.variant_id));
      const rb = rank.get(String(b.variant_id));
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return -1;
      if (rb !== undefined) return 1;
      return 0;
    });
  }

  const sortedItems = [...selected, ...unselected];
  const totalCount = sortedItems.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / itemsPerPage));
  const currentPage = Math.min(Math.max(1, page), totalPages);
  const paginatedItems = sortedItems.slice(
    (currentPage - 1) * itemsPerPage,
    currentPage * itemsPerPage
  );

  return {
    sortedItems,
    paginatedItems,
    totalCount,
    totalPages,
    currentPage,
  };
}
