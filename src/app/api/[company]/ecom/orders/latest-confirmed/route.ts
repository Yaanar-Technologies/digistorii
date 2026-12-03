import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";
import { getTenantSchemaByCompany } from "@/lib/tenant";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ company: string }> }
) {
  const client = await pool.connect();
  try {
    const { company } = await params;
    const url = new URL(req.url);
    const afterId = Number(url.searchParams.get("afterId") || "0");
    const since = url.searchParams.get("since");

    let schema = "";
    try {
      const tenantInfo = await getTenantSchemaByCompany(company);
      schema = tenantInfo.schema;
    } catch {
      return NextResponse.json(
        { success: false, error: `Company '${company}' not found.` },
        { status: 404 }
      );
    }

    let query = `
      SELECT o.id, o.order_no, o.total_amount, o.order_status, o.created_at,
             c.name as customer_name
      FROM "${schema}".online_orders o
      LEFT JOIN "${schema}".customers c ON c.id = o.customer_id
      WHERE o.order_status = 'confirmed'
    `;
    const queryParams: any[] = [];

    let returnRows: any[] = [];
    try {
      const returnsRes = await client.query(
        `SELECT r.id, r.order_id, r.status, r.return_reason, r.refund_amount, r.created_at,
                o.order_no, c.name as customer_name,
                jsonb_array_length(CASE WHEN jsonb_typeof(r.items) = 'array' THEN r.items ELSE '[]'::jsonb END) as item_count
         FROM "${schema}".order_returns r
         JOIN "${schema}".online_orders o ON o.id = r.order_id
         LEFT JOIN "${schema}".customers c ON c.id = r.customer_id
         WHERE r.status = 'requested'
         ORDER BY r.id DESC
         LIMIT 10`
      );
      returnRows = returnsRes.rows;
    } catch {
      returnRows = [];
    }

    if (afterId > 0) {
      queryParams.push(afterId);
      query += ` AND o.id > $${queryParams.length}`;
    } else if (since) {
      queryParams.push(since);
      query += ` AND o.updated_at > $${queryParams.length}::timestamptz`;
    } else {
      // Default: fetch the single latest confirmed order
      query += ` ORDER BY o.id DESC LIMIT 1`;
      const res = await client.query(query, queryParams);
      return NextResponse.json({
        success: true,
        orders: res.rows,
        returns: returnRows,
        latestId: res.rows[0]?.id || 0,
      });
    }

    query += ` ORDER BY o.id ASC LIMIT 20`;
    const res = await client.query(query, queryParams);

    return NextResponse.json({
      success: true,
      orders: res.rows,
      returns: returnRows,
      latestId: res.rows.length > 0 ? res.rows[res.rows.length - 1].id : afterId,
    });
  } catch (err: any) {
    console.error("[Latest Confirmed Orders Error]:", err);
    return NextResponse.json(
      { success: false, error: err.message || "Failed to fetch confirmed orders" },
      { status: 500 }
    );
  } finally {
    client.release();
  }
}
