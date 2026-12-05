import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";
import { requireStaff, staffDisplayName } from "@/lib/apiGuard";
import { canAccess } from "@/lib/accessControl";
import { normalizeProductTagSettings, type ProductTagSettings } from "@/lib/productTags";

/**
 * Saved tag layout for the tenant (one row). GET returns the saved settings or
 * defaults prefilled from the company (name, address of the default location, support contacts).
 * PUT saves them (inventory or settings access).
 */

type Ctx = { params: Promise<{ company: string }> };

async function ensureTable(schema: string) {
  const exists = await pool.query(
    `SELECT 1 FROM information_schema.tables WHERE table_schema = $1 AND table_name = 'product_tag_settings' LIMIT 1`,
    [schema]
  );
  if (exists.rowCount) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS "${schema}".product_tag_settings (
      id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      settings JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_by VARCHAR(150),
      updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `);
}

async function prefill(schema: string, companyId: number): Promise<Partial<ProductTagSettings>> {
  const out: Partial<ProductTagSettings> = {};
  try {
    const c = await pool.query(`SELECT company_name FROM public.companies WHERE id = $1 LIMIT 1`, [companyId]);
    if (c.rows[0]?.company_name) out.makerName = String(c.rows[0].company_name);
  } catch {
    /* optional */
  }
  try {
    const l = await pool.query(
      `SELECT registered_address_line_1, registered_address_line_2, registered_city, registered_state,
              registered_pincode, mobile, email
       FROM "${schema}".locations
       ORDER BY is_default DESC NULLS LAST, id ASC
       LIMIT 1`
    );
    const r = l.rows[0];
    if (r) {
      const cityLine = [r.registered_city, r.registered_state].filter(Boolean).join(", ");
      out.makerAddress = [r.registered_address_line_1, r.registered_address_line_2, cityLine]
        .filter(Boolean)
        .join(", ")
        .concat(r.registered_pincode ? ` - ${r.registered_pincode}` : "");
      const care = [r.mobile, r.email].filter(Boolean).join(" · ");
      if (care) out.customerCare = care;
    }
  } catch {
    /* optional */
  }
  try {
    const e = await pool.query(`SELECT support_phone, support_email FROM "${schema}".ecom_settings LIMIT 1`);
    const care = [e.rows[0]?.support_phone, e.rows[0]?.support_email].filter(Boolean).join(" · ");
    if (care) out.customerCare = care;
  } catch {
    /* table may not exist for POS-only tenants */
  }
  return out;
}

export async function GET(req: NextRequest, ctx: Ctx) {
  const { company } = await ctx.params;
  const g = await requireStaff(req, company);
  if (!g.ok) return g.response;
  try {
    await ensureTable(g.schema);
    const res = await pool.query(`SELECT settings, updated_at FROM "${g.schema}".product_tag_settings WHERE id = 1`);
    if (res.rowCount) {
      return NextResponse.json({
        success: true,
        saved: true,
        settings: normalizeProductTagSettings(res.rows[0].settings),
        updated_at: res.rows[0].updated_at,
      });
    }
    const defaults = normalizeProductTagSettings(await prefill(g.schema, g.companyId));
    return NextResponse.json({ success: true, saved: false, settings: defaults });
  } catch (err) {
    console.error("Product tag settings GET error:", err);
    return NextResponse.json({ success: false, error: "Failed to load tag settings" }, { status: 500 });
  }
}

export async function PUT(req: NextRequest, ctx: Ctx) {
  const { company } = await ctx.params;
  const g = await requireStaff(req, company);
  if (!g.ok) return g.response;
  if (!canAccess(g.staff.permissions, "inventory_access") && !canAccess(g.staff.permissions, "settings_access")) {
    return NextResponse.json({ success: false, error: "Forbidden: missing permission." }, { status: 403 });
  }
  try {
    const body = await req.json().catch(() => ({}));
    const settings = normalizeProductTagSettings((body as { settings?: unknown })?.settings ?? body);
    await ensureTable(g.schema);
    await pool.query(
      `INSERT INTO "${g.schema}".product_tag_settings (id, settings, updated_by, updated_at)
       VALUES (1, $1::jsonb, $2, NOW())
       ON CONFLICT (id) DO UPDATE SET settings = EXCLUDED.settings, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [JSON.stringify(settings), staffDisplayName(g.staff)]
    );
    return NextResponse.json({ success: true, settings });
  } catch (err) {
    console.error("Product tag settings PUT error:", err);
    return NextResponse.json({ success: false, error: "Failed to save tag settings" }, { status: 500 });
  }
}
