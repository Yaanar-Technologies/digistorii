export interface OrderConfirmedEventPayload {
  company: string;
  orderId: number;
  orderNo: string;
  totalAmount: number;
  customerName?: string;
  createdAt: string;
  notificationId?: string;
}

export function emitOrderConfirmed(
  company: string,
  orderData: {
    id: number;
    order_no: string;
    total_amount?: number | string;
    customer_name?: string;
    created_at?: string;
    notification_id?: string;
  }
) {
  try {
    const io = (global as any).io;
    if (!io) {
      console.warn("[SocketIO] global.io not found when emitting order:confirmed");
      return;
    }

    const normalizedCompany = (company || "").toLowerCase().trim();
    const payload: OrderConfirmedEventPayload = {
      company: normalizedCompany,
      orderId: Number(orderData.id),
      orderNo: orderData.order_no,
      totalAmount: orderData.total_amount ? Number(orderData.total_amount) : 0,
      customerName: orderData.customer_name || "",
      createdAt: orderData.created_at || new Date().toISOString(),
      notificationId: orderData.notification_id,
    };

    // Emit to specific company room
    io.to(`company:${normalizedCompany}`).emit("order:confirmed", payload);
    // Broadcast for any staff connected on general channel
    io.emit("order:confirmed", payload);

    console.log(`[SocketIO] Successfully emitted 'order:confirmed' for order ${payload.orderNo} (${normalizedCompany})`);
  } catch (err) {
    console.error("[SocketIO] Error in emitOrderConfirmed:", err);
  }
}

export interface OrderReturnRequestedEventPayload {
  company: string;
  orderId: number;
  orderNo: string;
  returnId: number;
  itemCount: number;
  reason: string;
  refundAmount?: number;
  customerName?: string;
  createdAt: string;
  notificationId?: string;
}

export function emitReturnRequested(
  company: string,
  returnData: {
    order_id: number;
    order_no: string;
    return_id: number;
    item_count: number;
    reason: string;
    refund_amount?: number | string;
    customer_name?: string;
    created_at?: string;
    notification_id?: string;
  }
) {
  try {
    const io = (global as any).io;
    if (!io) {
      console.warn("[SocketIO] global.io not found when emitting order:return_requested");
      return;
    }

    const normalizedCompany = (company || "").toLowerCase().trim();
    const payload: OrderReturnRequestedEventPayload = {
      company: normalizedCompany,
      orderId: Number(returnData.order_id),
      orderNo: returnData.order_no,
      returnId: Number(returnData.return_id),
      itemCount: Number(returnData.item_count || 1),
      reason: returnData.reason,
      refundAmount: returnData.refund_amount ? Number(returnData.refund_amount) : 0,
      customerName: returnData.customer_name || "",
      createdAt: returnData.created_at || new Date().toISOString(),
      notificationId: returnData.notification_id,
    };

    // Emit to specific company room
    io.to(`company:${normalizedCompany}`).emit("order:return_requested", payload);
    // Broadcast for any staff connected on general channel
    io.emit("order:return_requested", payload);

    console.log(`[SocketIO] Successfully emitted 'order:return_requested' for order ${payload.orderNo} (${normalizedCompany})`);
  } catch (err) {
    console.error("[SocketIO] Error in emitReturnRequested:", err);
  }
}
