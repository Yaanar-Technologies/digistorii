import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";
import { requireStaff } from "@/lib/apiGuard";
import { ensureWalletSchema, getWalletBalance, getWalletHistory } from "@/lib/customerWallet";

type Ctx = { params: Promise<{ company: string }> };

/** Staff: a customer's store-credit balance and recent entries. GET ?customer_id= */
export async function GET(req: NextRequest, ctx: Ctx) {
  const { company } = await ctx.params;
  const g = await requireStaff(req, company);
  if (!g.ok) return g.response;
  const customerId = Number(req.nextUrl.searchParams.get("customer_id"));
  if (!Number.isInteger(customerId) || customerId <= 0) {
    return NextResponse.json({ success: false, error: "customer_id is required" }, { status: 400 });
  }
  const client = await pool.connect();
  try {
    await ensureWalletSchema(client, g.schema);
    const [balance, history] = await Promise.all([
      getWalletBalance(client, g.schema, customerId),
      getWalletHistory(client, g.schema, customerId, 20),
    ]);
    return NextResponse.json({ success: true, customer_id: customerId, balance, history });
  } catch (err) {
    console.error("Wallet GET error:", err);
    return NextResponse.json({ success: false, error: "Failed to load wallet" }, { status: 500 });
  } finally {
    client.release();
  }
}
