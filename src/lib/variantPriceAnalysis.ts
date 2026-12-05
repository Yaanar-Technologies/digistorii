import type { Pool, PoolClient } from "pg";

/**
 * Price analysis per product variant for the Product Variant report:
 *  - current (new) price row and the previous (old) price row from product_pricing history
 *  - weighted average landed cost from posted purchase GRNs
 *    (PO rate + allocated extra cost per unit, weighted by GRN quantity received)
 *  - profit margin on the old price, the new price and on the average landed cost
 *
 * Margins here are on the selling price excluding GST (unit_price):
 *   margin % = (selling price excl. GST - cost) / selling price excl. GST x 100
 */

export type PriceSnapshot = {
  landed_price: number;
  base_cost: number;
  operational_cost: number;
  unit_price: number; // selling price excl. GST
  final_selling_price: number; // MRP incl. GST
  active_from: string | null; // YYYY-MM-DD
  margin_amount: number; // unit_price - landed_price
  margin_percent: number | null;
};

export type VariantPriceAnalysis = {
  variant_id: number;
  current: PriceSnapshot | null;
  previous: (PriceSnapshot & { changed_on: string | null }) | null;
  avg_landed_cost: number | null;
  avg_landed_basis: "grn" | "price" | null;
  grn_qty_received: number;
  avg_landed_margin_amount: number | null;
  avg_landed_margin_percent: number | null;
  selling_price_change: number | null;
  selling_price_change_percent: number | null;
  landed_cost_change: number | null;
  margin_change_points: number | null;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

function marginPercent(sellingExGst: number, cost: number): number | null {
  if (!(sellingExGst > 0)) return null;
  return round2(((sellingExGst - cost) / sellingExGst) * 100);
}

function toSnapshot(row: Record<string, unknown>, prefix: string): PriceSnapshot | null {
  if (row[`${prefix}_id`] == null) return null;
  const landed = Number(row[`${prefix}_landed_price`] ?? 0);
  const unit = Number(row[`${prefix}_unit_price`] ?? 0);
  return {
    landed_price: landed,
    base_cost: Number(row[`${prefix}_base_cost`] ?? 0),
    operational_cost: Number(row[`${prefix}_operational_cost`] ?? 0),
    unit_price: unit,
    final_selling_price: Number(row[`${prefix}_final_selling_price`] ?? 0),
    active_from: (row[`${prefix}_active_from`] as string | null) ?? null,
    margin_amount: round2(unit - landed),
    margin_percent: marginPercent(unit, landed),
  };
}

export function buildVariantPriceAnalysis(row: Record<string, unknown>): VariantPriceAnalysis {
  const current = toSnapshot(row, "cur");
  const prevBase = toSnapshot(row, "prev");
  const previous = prevBase
    ? { ...prevBase, changed_on: (row.cur_created_on as string | null) ?? null }
    : null;

  const grnQty = Number(row.grn_qty ?? 0);
  const grnCost = row.grn_avg_cost == null ? null : Number(row.grn_avg_cost);
  let avgLanded: number | null = null;
  let basis: VariantPriceAnalysis["avg_landed_basis"] = null;
  if (grnCost != null && grnQty > 0) {
    // GRN purchase cost + the current operational cost per unit (the same way landed price is built)
    avgLanded = round2(grnCost + (current?.operational_cost ?? 0));
    basis = "grn";
  } else if (current) {
    avgLanded = current.landed_price;
    basis = "price";
  }

  const sellNow = current?.unit_price ?? 0;
  const avgMarginAmount = avgLanded != null && current ? round2(sellNow - avgLanded) : null;
  const avgMarginPercent = avgLanded != null && current ? marginPercent(sellNow, avgLanded) : null;

  const priceChange =
    current && previous ? round2(current.final_selling_price - previous.final_selling_price) : null;
  const priceChangePercent =
    current && previous && previous.final_selling_price > 0
      ? round2(((current.final_selling_price - previous.final_selling_price) / previous.final_selling_price) * 100)
      : null;

  return {
    variant_id: Number(row.variant_id),
    current,
    previous,
    avg_landed_cost: avgLanded,
    avg_landed_basis: basis,
    grn_qty_received: grnQty,
    avg_landed_margin_amount: avgMarginAmount,
    avg_landed_margin_percent: avgMarginPercent,
    selling_price_change: priceChange,
    selling_price_change_percent: priceChangePercent,
    landed_cost_change: current && previous ? round2(current.landed_price - previous.landed_price) : null,
    margin_change_points:
      current?.margin_percent != null && previous?.margin_percent != null
        ? round2(current.margin_percent - previous.margin_percent)
        : null,
  };
}

function priceColumns(alias: string, prefix: string) {
  return `
      ${alias}.id AS ${prefix}_id,
      ${alias}.landed_price AS ${prefix}_landed_price,
      ${alias}.base_cost AS ${prefix}_base_cost,
      ${alias}.operational_cost AS ${prefix}_operational_cost,
      ${alias}.unit_price AS ${prefix}_unit_price,
      ${alias}.final_selling_price AS ${prefix}_final_selling_price,
      to_char(${alias}.active_from, 'YYYY-MM-DD') AS ${prefix}_active_from`;
}

/** SQL returning one analysis row per variant id in $1 (int[]). */
export function variantPriceAnalysisSql(schema: string) {
  const s = `"${schema}"`;
  return `
    SELECT
      v.id AS variant_id,
      ${priceColumns("cur", "cur")},
      to_char(cur.created_at, 'YYYY-MM-DD') AS cur_created_on,
      ${priceColumns("prev", "prev")},
      grn.qty AS grn_qty,
      grn.avg_cost AS grn_avg_cost
    FROM ${s}.product_variants v
    LEFT JOIN LATERAL (
      SELECT pp.*
      FROM ${s}.product_pricing pp
      WHERE pp.variant_id = v.id AND pp.is_active = TRUE
      ORDER BY pp.created_at DESC, pp.id DESC
      LIMIT 1
    ) cur ON TRUE
    LEFT JOIN LATERAL (
      -- Previous price = latest older row that is no longer active
      SELECT pp.*
      FROM ${s}.product_pricing pp
      WHERE pp.variant_id = v.id
        AND pp.is_active = FALSE
        AND (cur.id IS NULL OR pp.id <> cur.id)
        AND (cur.created_at IS NULL OR pp.created_at <= cur.created_at)
      ORDER BY pp.created_at DESC, pp.id DESC
      LIMIT 1
    ) prev ON TRUE
    LEFT JOIN LATERAL (
      -- Weighted average purchase cost of stock received through posted GRNs
      SELECT
        SUM(r.qty) AS qty,
        SUM(r.qty * r.unit_cost) / NULLIF(SUM(r.qty), 0) AS avg_cost
      FROM (
        SELECT
          sl.qty_in AS qty,
          (
            SELECT SUM(pd.qty * pd.rate + COALESCE(pd.extra_cost_allocated, 0)) / NULLIF(SUM(pd.qty), 0)
            FROM ${s}.purchase_detail pd
            WHERE pd.purchase_id = gh.purchase_id
              AND pd.product_id = v.id
          ) AS unit_cost
        FROM ${s}.stock_ledger sl
        JOIN ${s}.grn_header gh ON gh.id = sl.ref_id
        WHERE sl.product_id = v.id
          AND sl.ref_type = 'grn_header'
          AND sl.qty_in > 0
      ) r
      WHERE r.unit_cost IS NOT NULL
    ) grn ON TRUE
    WHERE v.id = ANY($1::bigint[])
  `;
}

export async function loadVariantPriceAnalysis(
  db: Pool | PoolClient,
  schema: string,
  variantIds: number[]
): Promise<Map<number, VariantPriceAnalysis>> {
  const ids = Array.from(new Set(variantIds.filter((id) => Number.isFinite(id) && id > 0)));
  const map = new Map<number, VariantPriceAnalysis>();
  if (ids.length === 0) return map;
  const res = await db.query(variantPriceAnalysisSql(schema), [ids]);
  for (const row of res.rows) {
    const analysis = buildVariantPriceAnalysis(row);
    map.set(analysis.variant_id, analysis);
  }
  return map;
}
