import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";
import { getStorefrontCustomerSession } from "@/lib/storefrontAuth";
import { getWalletBalance, getWalletHistory } from "@/lib/customerWallet";

/** Signed-in shopper: own store-credit balance and recent entries (read only). */
export async function GET(req: NextRequest, { params }: { params: Promise<{ company: string }> }) {
  const { company } = await params;
  const session = await getStorefrontCustomerSession(req, company);
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  }
  try {
    const [balance, history] = await Promise.all([
      getWalletBalance(pool, session.schema, session.customerId),
      getWalletHistory(pool, session.schema, session.customerId, 20),
    ]);
    return NextResponse.json({
      success: true,
      balance,
      history: history.map((h) => ({
        id: h.id,
        entry_type: h.entry_type,
        amount: h.amount,
        source: h.source,
        note: h.note,
        balance_after: h.balance_after,
        created_at: h.created_at,
      })),
    });
  } catch (err) {
    console.error("Customer wallet GET error:", err);
    return NextResponse.json({ success: false, error: "Failed to load store credit" }, { status: 500 });
  }
}
