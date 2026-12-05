import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";
import { requireStaff } from "@/lib/apiGuard";
import { canAccess } from "@/lib/accessControl";
import type { ProductTagItem } from "@/lib/productTags";

/**
 * Product price tags: items to print.
 *   GET  ?q=text            search variants to add to a print run
 *   POST {variant_ids}      tags for chosen variants (1 copy each)
 *   POST {product_ids}      tags for every active variant of these products (1 copy each)
 *   POST {grn_id}           tags for a GRN, copies = quantity received on that GRN
 * MRP is the active price row's final selling price (incl. GST). No discount is applied.
 */

type Ctx = { params: Promise<{ company: string }> };

async function guard(req: NextRequest, ctx: Ctx) {
  const { company } = await ctx.params;
  const g = await requireStaff(req, company);
  if (!g.ok) return g;
  const perms = g.staff.permissions;
  if (!canAccess(perms, "inventory_access") && !canAccess(perms, "purchase_access")) {
    return {
      ok: false as const,
      response: NextResponse.json({ success: false, error: "Forbidden: missing permission." }, { status: 403 }),
    };
  }
  return g;
}

function selectSql(schema: string, where: string, extraCols = "", extraJoin = "") {
  const s = `"${schema}"`;
  return `
    SELECT
      pv.id::int AS variant_id,
      p.id::int AS product_id,
      p.name AS product_name,
      p.product_code,
      pv.sku,
      pv.barcode,
      pc.color_name AS color,
      pv.size,
      p.hsn_code,
      pp.final_selling_price AS mrp
      ${extraCols}
    FROM ${s}.product_variants pv
    JOIN ${s}.products p ON p.id = pv.product_id
    LEFT JOIN ${s}.product_colors pc ON pc.id::text = pv.color_id::text
    LEFT JOIN LATERAL (
      SELECT final_selling_price
      FROM ${s}.product_pricing
      WHERE variant_id = pv.id AND is_active = TRUE
      ORDER BY created_at DESC, id DESC
      LIMIT 1
    ) pp ON TRUE
    ${extraJoin}
    WHERE ${where}
  `;
}

function toItem(row: Record<string, unknown>, copies: number, packedOn: string | null): ProductTagItem {
  return {
    variant_id: Number(row.variant_id),
    product_id: Number(row.product_id),
    product_name: String(row.product_name || ""),
    product_code: (row.product_code as string) || null,
    sku: (row.sku as string) || null,
    barcode: (row.barcode as string) || null,
    color: (row.color as string) || null,
    size: (row.size as string) || null,
    hsn_code: (row.hsn_code as string) || null,
    mrp: row.mrp == null ? null : Number(row.mrp),
    packed_on: packedOn,
    copies: Math.max(1, Math.min(9999, Math.round(copies) || 1)),
  };
}

const idList = (value: unknown) =>
  Array.isArray(value)
    ? Array.from(new Set(value.map((v) => Number(v)).filter((v) => Number.isInteger(v) && v > 0))).slice(0, 2000)
    : [];

export async function GET(req: NextRequest, ctx: Ctx) {
  const g = await guard(req, ctx);
  if (!g.ok) return g.response;
  const q = String(req.nextUrl.searchParams.get("q") || "").trim();
  if (q.length < 2) return NextResponse.json({ success: true, items: [] });
  try {
    const res = await pool.query(
      `${selectSql(
        g.schema,
        `pv.status IN ('draft', 'active')
         AND (p.name ILIKE $1 OR pv.sku ILIKE $1 OR pv.barcode ILIKE $1 OR p.product_code ILIKE $1)`
      )}
      ORDER BY p.name, pv.sku
      LIMIT 30`,
      [`%${q}%`]
    );
    return NextResponse.json({ success: true, items: res.rows.map((r) => toItem(r, 1, null)) });
  } catch (err) {
    console.error("Product tags search error:", err);
    return NextResponse.json({ success: false, error: "Failed to search products" }, { status: 500 });
  }
}

export async function POST(req: NextRequest, ctx: Ctx) {
  const g = await guard(req, ctx);
  if (!g.ok) return g.response;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

  try {
    const grnId = Number(body.grn_id);
    if (Number.isInteger(grnId) && grnId > 0) {
      const res = await pool.query(
        `${selectSql(
          g.schema,
          `gd.grn_id = $1`,
          `, SUM(gd.qty) AS grn_qty, to_char(MAX(gh.grn_date), 'YYYY-MM-DD') AS grn_date, MIN(gd.id) AS first_line`,
          `JOIN "${g.schema}".grn_detail gd ON gd.product_id = pv.id
           JOIN "${g.schema}".grn_header gh ON gh.id = gd.grn_id`
        )}
        GROUP BY pv.id, p.id, p.name, p.product_code, pv.sku, pv.barcode, pc.color_name, pv.size, p.hsn_code, pp.final_selling_price
        ORDER BY first_line`,
        [grnId]
      );
      return NextResponse.json({
        success: true,
        items: res.rows.map((r) => toItem(r, Number(r.grn_qty || 1), (r.grn_date as string) || null)),
      });
    }

    const variantIds = idList(body.variant_ids);
    const productIds = idList(body.product_ids);
    if (!variantIds.length && !productIds.length) {
      return NextResponse.json(
        { success: false, error: "Send variant_ids, product_ids or grn_id." },
        { status: 400 }
      );
    }
    const res = variantIds.length
      ? await pool.query(`${selectSql(g.schema, `pv.id = ANY($1::bigint[])`)} ORDER BY array_position($1::bigint[], pv.id::bigint)`, [variantIds])
      : await pool.query(
          `${selectSql(g.schema, `pv.product_id = ANY($1::bigint[]) AND pv.status IN ('draft', 'active')`)} ORDER BY p.name, pv.id`,
          [productIds]
        );
    return NextResponse.json({ success: true, items: res.rows.map((r) => toItem(r, 1, null)) });
  } catch (err) {
    console.error("Product tags load error:", err);
    return NextResponse.json({ success: false, error: "Failed to load tag items" }, { status: 500 });
  }
}
