import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";
import { requireStaff, staffDisplayName } from "@/lib/apiGuard";
import { ensureWalletSchema, loadRefundPolicy, saveRefundPolicy } from "@/lib/customerWallet";
import { normalizeRefundPolicy } from "@/lib/refundPolicy";

type Ctx = { params: Promise<{ company: string }> };

/** Refund policy business decision (POS and online store). Read: any staff. Write: settings access. */
export async function GET(req: NextRequest, ctx: Ctx) {
  const { company } = await ctx.params;
  const g = await requireStaff(req, company);
  if (!g.ok) return g.response;
  try {
    // Also makes sure the wallet tables and the "Store Credit (Wallet)" payment mode exist for the POS
    await ensureWalletSchema(pool, g.schema);
    return NextResponse.json({ success: true, policy: await loadRefundPolicy(pool, g.schema) });
  } catch (err) {
    console.error("Refund policy GET error:", err);
    return NextResponse.json({ success: false, error: "Failed to load refund policy" }, { status: 500 });
  }
}

export async function PUT(req: NextRequest, ctx: Ctx) {
  const { company } = await ctx.params;
  const g = await requireStaff(req, company, { permission: "settings_access" });
  if (!g.ok) return g.response;
  try {
    const body = await req.json().catch(() => ({}));
    const policy = normalizeRefundPolicy((body as { policy?: unknown })?.policy ?? body);
    await saveRefundPolicy(pool, g.schema, policy, staffDisplayName(g.staff));
    return NextResponse.json({ success: true, policy });
  } catch (err) {
    console.error("Refund policy PUT error:", err);
    return NextResponse.json({ success: false, error: "Failed to save refund policy" }, { status: 500 });
  }
}
