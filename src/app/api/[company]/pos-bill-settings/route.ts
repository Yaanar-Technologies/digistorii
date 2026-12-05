import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";
import { requireStaff, staffDisplayName } from "@/lib/apiGuard";
import { canAccess } from "@/lib/accessControl";
import { normalizePosBillSettings } from "@/lib/posBillSettings";
import { loadPosBillSettings, savePosBillSettings } from "@/lib/posBillSettingsServer";
import { loadRefundPolicy } from "@/lib/customerWallet";

type Ctx = { params: Promise<{ company: string }> };

/** POS bill print settings (sale / exchange / credit note slips). */
export async function GET(req: NextRequest, ctx: Ctx) {
  const { company } = await ctx.params;
  const g = await requireStaff(req, company);
  if (!g.ok) return g.response;
  try {
    const [settings, policy] = await Promise.all([loadPosBillSettings(pool, g.schema), loadRefundPolicy(pool, g.schema)]);
    return NextResponse.json({ success: true, settings, returnPolicyText: policy.returnPolicyText });
  } catch (err) {
    console.error("POS bill settings GET error:", err);
    return NextResponse.json({ success: false, error: "Failed to load bill settings" }, { status: 500 });
  }
}

export async function PUT(req: NextRequest, ctx: Ctx) {
  const { company } = await ctx.params;
  const g = await requireStaff(req, company);
  if (!g.ok) return g.response;
  if (!canAccess(g.staff.permissions, "settings_access") && !canAccess(g.staff.permissions, "sales_billing_access")) {
    return NextResponse.json({ success: false, error: "Forbidden: missing permission." }, { status: 403 });
  }
  try {
    const body = await req.json().catch(() => ({}));
    const settings = normalizePosBillSettings((body as { settings?: unknown })?.settings ?? body);
    await savePosBillSettings(pool, g.schema, settings, staffDisplayName(g.staff));
    return NextResponse.json({ success: true, settings });
  } catch (err) {
    console.error("POS bill settings PUT error:", err);
    return NextResponse.json({ success: false, error: "Failed to save bill settings" }, { status: 500 });
  }
}
