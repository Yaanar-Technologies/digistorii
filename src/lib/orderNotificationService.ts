import { Pool, PoolClient } from "pg";
import { emitOrderConfirmed, emitReturnRequested } from "./socketEmitter";

type Queryable = Pool | PoolClient;

export interface OrderNotificationInput {
  orderId: number;
  orderNo: string;
  totalAmount?: number | string;
  customerName?: string;
  createdAt?: string;
}

/**
 * Persists an order confirmed notification in the tenant's database
 * and broadcasts real-time socket events for both the bell notification
 * and the floating toast alert.
 */
export async function createAndBroadcastOrderConfirmedNotification(
  client: Queryable,
  schema: string,
  companyId: number,
  companySlug: string,
  orderData: OrderNotificationInput
): Promise<string | null> {
  try {
    const orderId = Number(orderData.orderId);
    if (!orderId || isNaN(orderId)) {
      console.warn("[OrderNotificationService] Invalid orderId:", orderData.orderId);
      return null;
    }

    const orderNo = orderData.orderNo || `ORD-${orderId}`;
    let totalAmount = Number(orderData.totalAmount || 0);
    let customerName = orderData.customerName || "";

    // 1. Check for existing notification (Idempotency deduplication)
    const existingRes = await client.query(
      `SELECT id FROM "${schema}".notifications
       WHERE type = 'order_confirmed'
         AND ((metadata->>'order_id')::bigint = $1 OR metadata->>'order_no' = $2)
       LIMIT 1`,
      [orderId, orderNo]
    );

    if (existingRes.rowCount && existingRes.rowCount > 0) {
      const existingId = existingRes.rows[0].id;
      console.log(`[OrderNotificationService] Notification already exists for order #${orderNo} (${existingId}). Skipping duplicate insert.`);
      // Still emit real-time event if needed
      emitOrderConfirmed(companySlug, {
        id: orderId,
        order_no: orderNo,
        total_amount: totalAmount,
        customer_name: customerName,
        notification_id: existingId,
      });
      return existingId;
    }

    // 2. Resolve companyId if missing or 0
    if (!companyId || isNaN(companyId) || companyId <= 0) {
      try {
        const compRes = await client.query(
          `SELECT company_id FROM "${schema}".online_orders WHERE id = $1 LIMIT 1`,
          [orderId]
        );
        if (compRes.rowCount && compRes.rows[0]?.company_id) {
          companyId = Number(compRes.rows[0].company_id);
        } else {
          const compBySlug = await client.query(
            `SELECT id FROM public.companies WHERE subdomain_url = $1 OR schema_name = $2 LIMIT 1`,
            [companySlug, schema]
          );
          if (compBySlug.rowCount && compBySlug.rows[0]?.id) {
            companyId = Number(compBySlug.rows[0].id);
          }
        }
      } catch (lookupErr) {
        console.warn("[OrderNotificationService] Could not resolve companyId:", lookupErr);
      }
    }

    // 3. Resolve customer name and total amount if missing
    if (!customerName || totalAmount <= 0) {
      try {
        const orderLookup = await client.query(
          `SELECT o.total_amount, c.name as customer_name
           FROM "${schema}".online_orders o
           LEFT JOIN "${schema}".customers c ON c.id = o.customer_id
           WHERE o.id = $1
           LIMIT 1`,
          [orderId]
        );
        if (orderLookup.rowCount && orderLookup.rowCount > 0) {
          if (!customerName && orderLookup.rows[0].customer_name) {
            customerName = orderLookup.rows[0].customer_name;
          }
          if (totalAmount <= 0 && orderLookup.rows[0].total_amount) {
            totalAmount = Number(orderLookup.rows[0].total_amount);
          }
        }
      } catch (lookupErr) {
        console.warn("[OrderNotificationService] Could not lookup order details:", lookupErr);
      }
    }

    const title = "New Order Confirmed!";
    const formattedAmount = totalAmount > 0
      ? `Rs. ${totalAmount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : "";
    const message = customerName
      ? `Order #${orderNo} has been placed and confirmed for ${formattedAmount} by ${customerName}.`
      : `Order #${orderNo} has been placed and confirmed for ${formattedAmount}.`;

    const metadata = {
      order_id: orderId,
      order_no: orderNo,
      customer_name: customerName,
      total_amount: totalAmount,
      target_route: `/${companySlug}/workspace/ecom-orders/${orderId}`,
      list_route: `/${companySlug}/workspace/ecom-orders`,
    };

    // 4. Insert into notifications table
    const notifRes = await client.query(
      `INSERT INTO "${schema}".notifications (type, title, message, metadata, created_at)
       VALUES ('order_confirmed', $1, $2, $3, NOW())
       RETURNING id, created_at`,
      [title, message, JSON.stringify(metadata)]
    );

    const notificationId = notifRes.rows[0]?.id;
    const createdAt = notifRes.rows[0]?.created_at || new Date().toISOString();

    // 5. Find all staff recipients for this company
    let recipients: Array<{ id: number }> = [];
    try {
      const usersRes = await client.query(
        `SELECT DISTINCT u.id
         FROM public.users u
         LEFT JOIN "${schema}".notification_subscriptions ns
           ON ns.user_id = u.id AND ns.event_type = 'order_confirmed'
         WHERE (u.company_id = $1 OR u.company_id IN (
           SELECT id FROM public.companies WHERE subdomain_url = $2 OR schema_name = $3
         ))
           AND (u.is_active IS NULL OR u.is_active = true)
           AND (ns.enabled IS NULL OR ns.enabled = true)`,
        [companyId || 0, companySlug, schema]
      );
      recipients = usersRes.rows;
    } catch {
      const fallbackUsers = await client.query(
        `SELECT DISTINCT id FROM public.users
         WHERE (company_id = $1 OR company_id IN (SELECT id FROM public.companies WHERE subdomain_url = $2 OR schema_name = $3))
           AND (is_active IS NULL OR is_active = true)`,
        [companyId || 0, companySlug, schema]
      );
      recipients = fallbackUsers.rows;
    }
    const io = (global as any).io;

    // 5. Insert notification recipients and emit notification:new
    for (const user of recipients) {
      await client.query(
        `INSERT INTO "${schema}".notification_recipients (notification_id, user_id, is_read, created_at)
         VALUES ($1, $2, false, NOW())
         ON CONFLICT (notification_id, user_id) DO NOTHING`,
        [notificationId, user.id]
      );

      if (io) {
        io.to(`user:${user.id}`).emit("notification:new", {
          id: notificationId,
          type: "order_confirmed",
          title,
          message,
          metadata,
          created_at: createdAt,
        });
      }
    }

    // 6. Emit order:confirmed for company room and general listeners
    emitOrderConfirmed(companySlug, {
      id: orderId,
      order_no: orderNo,
      total_amount: totalAmount,
      customer_name: customerName,
      created_at: createdAt,
      notification_id: notificationId,
    });

    console.log(`[OrderNotificationService] Created notification (${notificationId}) for order #${orderNo} with ${recipients.length} recipients.`);
    return notificationId;
  } catch (err) {
    console.error("[OrderNotificationService] Failed to create order confirmed notification:", err);
    return null;
  }
}

export interface OrderReturnNotificationInput {
  orderId: number;
  orderNo: string;
  returnId: number;
  itemCount: number;
  reason: string;
  refundAmount?: number | string;
  customerName?: string;
  createdAt?: string;
}

/**
 * Persists an order return requested notification in the tenant's database
 * and broadcasts real-time socket events for both the bell notification
 * and the floating toast alert.
 */
export async function createAndBroadcastReturnRequestedNotification(
  client: Queryable,
  schema: string,
  companyId: number,
  companySlug: string,
  returnData: OrderReturnNotificationInput
): Promise<string | null> {
  try {
    const orderId = Number(returnData.orderId);
    const returnId = Number(returnData.returnId);
    if (!orderId || isNaN(orderId)) {
      console.warn("[OrderNotificationService] Invalid orderId for return:", returnData.orderId);
      return null;
    }

    const orderNo = returnData.orderNo || `ORD-${orderId}`;
    const itemCount = Number(returnData.itemCount || 1);
    const reason = returnData.reason || "Return requested";
    const refundAmount = Number(returnData.refundAmount || 0);
    let customerName = returnData.customerName || "";

    // 1. Idempotency deduplication: check if notification already exists for this return_id
    const existingRes = await client.query(
      `SELECT id FROM "${schema}".notifications
       WHERE type = 'order_return_requested'
         AND (metadata->>'return_id')::bigint = $1
       LIMIT 1`,
      [returnId]
    );

    if (existingRes.rowCount && existingRes.rowCount > 0) {
      const existingId = existingRes.rows[0].id;
      console.log(`[OrderNotificationService] Return notification already exists for return #${returnId} (${existingId}). Skipping duplicate.`);
      emitReturnRequested(companySlug, {
        order_id: orderId,
        order_no: orderNo,
        return_id: returnId,
        item_count: itemCount,
        reason,
        refund_amount: refundAmount,
        customer_name: customerName,
        notification_id: existingId,
      });
      return existingId;
    }

    // 2. Resolve companyId if missing or 0
    if (!companyId || isNaN(companyId) || companyId <= 0) {
      try {
        const compRes = await client.query(
          `SELECT company_id FROM "${schema}".online_orders WHERE id = $1 LIMIT 1`,
          [orderId]
        );
        if (compRes.rowCount && compRes.rows[0]?.company_id) {
          companyId = Number(compRes.rows[0].company_id);
        } else {
          const compBySlug = await client.query(
            `SELECT id FROM public.companies WHERE subdomain_url = $1 OR schema_name = $2 LIMIT 1`,
            [companySlug, schema]
          );
          if (compBySlug.rowCount && compBySlug.rows[0]?.id) {
            companyId = Number(compBySlug.rows[0].id);
          }
        }
      } catch (lookupErr) {
        console.warn("[OrderNotificationService] Could not resolve companyId for return:", lookupErr);
      }
    }

    // 3. Resolve customer name if missing
    if (!customerName) {
      try {
        const orderLookup = await client.query(
          `SELECT c.name as customer_name
           FROM "${schema}".online_orders o
           LEFT JOIN "${schema}".customers c ON c.id = o.customer_id
           WHERE o.id = $1
           LIMIT 1`,
          [orderId]
        );
        if (orderLookup.rowCount && orderLookup.rowCount > 0 && orderLookup.rows[0].customer_name) {
          customerName = orderLookup.rows[0].customer_name;
        }
      } catch (lookupErr) {
        console.warn("[OrderNotificationService] Could not lookup customer for return:", lookupErr);
      }
    }

    const title = "Order Return Requested";
    const formattedAmount = refundAmount > 0
      ? ` (Est. Refund: Rs. ${refundAmount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })})`
      : "";
    const message = customerName
      ? `Return requested for order #${orderNo} by ${customerName} (${itemCount} item(s): ${reason})${formattedAmount}.`
      : `Return requested for order #${orderNo} (${itemCount} item(s): ${reason})${formattedAmount}.`;

    const metadata = {
      order_id: orderId,
      order_no: orderNo,
      return_id: returnId,
      item_count: itemCount,
      reason: reason,
      refund_amount: refundAmount,
      customer_name: customerName,
      target_route: `/${companySlug}/workspace/ecom-orders/${orderId}`,
      list_route: `/${companySlug}/workspace/ecom-orders`,
    };

    // 4. Insert into notifications table
    const notifRes = await client.query(
      `INSERT INTO "${schema}".notifications (type, title, message, metadata, created_at)
       VALUES ('order_return_requested', $1, $2, $3, NOW())
       RETURNING id, created_at`,
      [title, message, JSON.stringify(metadata)]
    );

    const notificationId = notifRes.rows[0]?.id;
    const createdAt = notifRes.rows[0]?.created_at || new Date().toISOString();

    // 5. Find all staff recipients for this company
    let recipients: Array<{ id: number }> = [];
    try {
      const usersRes = await client.query(
        `SELECT DISTINCT u.id
         FROM public.users u
         LEFT JOIN "${schema}".notification_subscriptions ns
           ON ns.user_id = u.id AND ns.event_type = 'order_return_requested'
         WHERE (u.company_id = $1 OR u.company_id IN (
           SELECT id FROM public.companies WHERE subdomain_url = $2 OR schema_name = $3
         ))
           AND (u.is_active IS NULL OR u.is_active = true)
           AND (ns.enabled IS NULL OR ns.enabled = true)`,
        [companyId || 0, companySlug, schema]
      );
      recipients = usersRes.rows;
    } catch {
      const fallbackUsers = await client.query(
        `SELECT DISTINCT id FROM public.users
         WHERE (company_id = $1 OR company_id IN (SELECT id FROM public.companies WHERE subdomain_url = $2 OR schema_name = $3))
           AND (is_active IS NULL OR is_active = true)`,
        [companyId || 0, companySlug, schema]
      );
      recipients = fallbackUsers.rows;
    }
    const io = (global as any).io;

    // 5. Insert notification recipients and emit notification:new
    for (const user of recipients) {
      await client.query(
        `INSERT INTO "${schema}".notification_recipients (notification_id, user_id, is_read, created_at)
         VALUES ($1, $2, false, NOW())
         ON CONFLICT (notification_id, user_id) DO NOTHING`,
        [notificationId, user.id]
      );

      if (io) {
        io.to(`user:${user.id}`).emit("notification:new", {
          id: notificationId,
          type: "order_return_requested",
          title,
          message,
          metadata,
          created_at: createdAt,
        });
      }
    }

    // 6. Emit order:return_requested for company room and general listeners
    emitReturnRequested(companySlug, {
      order_id: orderId,
      order_no: orderNo,
      return_id: returnId,
      item_count: itemCount,
      reason,
      refund_amount: refundAmount,
      customer_name: customerName,
      created_at: createdAt,
      notification_id: notificationId,
    });

    console.log(`[OrderNotificationService] Created return notification (${notificationId}) for order #${orderNo} with ${recipients.length} recipients.`);
    return notificationId;
  } catch (err) {
    console.error("[OrderNotificationService] Failed to create return notification:", err);
    return null;
  }
}
