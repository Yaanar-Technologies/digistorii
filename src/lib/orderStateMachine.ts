import { PoolClient } from "pg";
import Razorpay from "razorpay";
import { decryptSecret } from "@/lib/cryptoHelper";
import { postOnlineOrderToLedger, releaseOrderReservations } from "@/lib/inventoryLedgerService";

export type OrderStatus =
  | "placed"
  | "confirmed"
  | "packed"
  | "shipped"
  | "out_for_delivery"
  | "delivered"
  | "cancelled"
  | "payment_failed"
  | "returned"
  | "refunded";

export type PaymentStatus =
  | "pending"
  | "authorized"
  | "paid"
  | "failed"
  | "refunded"
  | "partial";

export type DeliveryStatus =
  | "not_shipped"
  | "picked_up"
  | "in_transit"
  | "out_for_delivery"
  | "delivered"
  | "failed_delivery"
  | "rto";

export interface TransitionOptions {
  changedBy: string;
  note?: string;
  allowFastForward?: boolean;
}

/**
 * Custom typed error for invalid or rejected state transitions.
 */
export class OrderTransitionError extends Error {
  public readonly orderId: number;
  public readonly fromStatus: string;
  public readonly toStatus: string;
  public readonly reason: string;
  public readonly statusType: "order" | "payment" | "delivery";

  constructor(
    orderId: number,
    fromStatus: string,
    toStatus: string,
    reason: string,
    statusType: "order" | "payment" | "delivery" = "order"
  ) {
    super(
      `[Order #${orderId}] Cannot transition ${statusType}_status from '${fromStatus}' to '${toStatus}': ${reason}`
    );
    this.name = "OrderTransitionError";
    this.orderId = orderId;
    this.fromStatus = fromStatus;
    this.toStatus = toStatus;
    this.reason = reason;
    this.statusType = statusType;
    Object.setPrototypeOf(this, OrderTransitionError.prototype);
  }
}

/**
 * Adjacency map of legal Order Status transitions.
 *
 * Legal transitions:
 *  - placed            -> [confirmed, cancelled, payment_failed]
 *  - confirmed         -> [packed, cancelled]
 *  - packed            -> [shipped, cancelled]
 *  - shipped           -> [out_for_delivery, returned]
 *  - out_for_delivery  -> [delivered, returned]
 *  - delivered         -> [returned]
 *  - payment_failed    -> [placed, cancelled]
 *  - returned          -> [refunded]
 *  - cancelled         -> [] (Terminal)
 *  - refunded          -> [] (Terminal)
 */
export const ORDER_STATUS_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  placed: ["confirmed", "cancelled", "payment_failed"],
  confirmed: ["packed", "cancelled"],
  packed: ["shipped", "cancelled"],
  shipped: ["out_for_delivery", "returned"],
  out_for_delivery: ["delivered", "returned"],
  delivered: ["returned"],
  payment_failed: ["placed", "cancelled"],
  returned: ["refunded"],
  cancelled: [],
  refunded: [],
} as const;

/**
 * Adjacency map of legal Payment Status transitions.
 *
 * Legal transitions:
 *  - pending     -> [authorized, paid, failed]
 *  - authorized  -> [paid, failed, refunded]
 *  - paid        -> [refunded, partial]
 *  - failed      -> [pending, paid]
 *  - partial     -> [paid, refunded]
 *  - refunded    -> [] (Terminal)
 */
export const PAYMENT_STATUS_TRANSITIONS: Record<PaymentStatus, readonly PaymentStatus[]> = {
  pending: ["authorized", "paid", "failed"],
  authorized: ["paid", "failed", "refunded"],
  paid: ["refunded", "partial"],
  failed: ["pending", "paid"],
  partial: ["paid", "refunded"],
  refunded: [],
} as const;

/**
 * Adjacency map of legal Delivery Status transitions.
 *
 * Legal transitions:
 *  - not_shipped       -> [picked_up, in_transit]
 *  - picked_up         -> [in_transit, out_for_delivery, failed_delivery, rto]
 *  - in_transit        -> [out_for_delivery, failed_delivery, rto]
 *  - out_for_delivery  -> [delivered, failed_delivery, rto]
 *  - failed_delivery   -> [out_for_delivery, rto, not_shipped]
 *  - delivered         -> [rto]
 *  - rto               -> [] (Terminal)
 */
export const DELIVERY_STATUS_TRANSITIONS: Record<DeliveryStatus, readonly DeliveryStatus[]> = {
  not_shipped: ["picked_up", "in_transit"],
  picked_up: ["in_transit", "out_for_delivery", "failed_delivery", "rto"],
  in_transit: ["out_for_delivery", "failed_delivery", "rto"],
  out_for_delivery: ["delivered", "failed_delivery", "rto"],
  failed_delivery: ["out_for_delivery", "rto", "not_shipped"],
  delivered: ["rto"],
  rto: [],
} as const;

const DELIVERY_FORWARD_RANK: Record<DeliveryStatus, number> = {
  not_shipped: 0,
  picked_up: 1,
  in_transit: 2,
  out_for_delivery: 3,
  failed_delivery: 3,
  delivered: 4,
  rto: 5,
};

/* ==========================================================================
   Order State Machine Implementation
   ========================================================================== */

class OrderStateMachine {
  /**
   * Transition order_status of an online order with row-level locking,
   * audit logging, and in-transaction side effects.
   */
  public async transitionOrderStatus(
    client: PoolClient,
    schema: string,
    orderId: number,
    toStatus: string,
    opts: TransitionOptions
  ): Promise<void> {
    const targetStatus = toStatus as OrderStatus;

    // 1. Row-level lock on the online_orders row
    const orderRes = await client.query(
      `SELECT id, order_no, company_id, customer_id, order_status, payment_status, payment_method, delivery_status, total_amount
       FROM "${schema}".online_orders
       WHERE id = $1
       FOR UPDATE`,
      [orderId]
    );

    if (!orderRes.rowCount) {
      throw new OrderTransitionError(
        orderId,
        "unknown",
        toStatus,
        "Order not found",
        "order"
      );
    }

    const order = orderRes.rows[0];
    const fromStatus = order.order_status as OrderStatus;

    // 2. Idempotent no-op guard
    if (fromStatus === targetStatus) {
      console.warn(
        `[OrderStateMachine] Order #${orderId} is already in order_status '${toStatus}'. Skipping transition.`
      );
      return;
    }

    // 3. Adjacency map validation
    const allowedTargets = ORDER_STATUS_TRANSITIONS[fromStatus] || [];
    if (!allowedTargets.includes(targetStatus)) {
      throw new OrderTransitionError(
        orderId,
        fromStatus,
        toStatus,
        `Transition from '${fromStatus}' to '${toStatus}' is not allowed. Valid targets: [${allowedTargets.join(", ")}]`,
        "order"
      );
    }

    // 4. Execute pre-update verification and side effects
    await this.applyOrderSideEffects(
      client,
      schema,
      order,
      fromStatus,
      targetStatus,
      opts
    );

    // 5. Update online_orders
    await client.query(
      `UPDATE "${schema}".online_orders
       SET order_status = $1,
           updated_by = $2,
           updated_at = NOW()
       WHERE id = $3`,
      [targetStatus, opts.changedBy, orderId]
    );

    // 6. Insert audit history
    await client.query(
      `INSERT INTO "${schema}".online_order_status_history
         (order_id, status_type, from_status, to_status, changed_by, note, created_at)
       VALUES ($1, 'order', $2, $3, $4, $5, NOW())`,
      [orderId, fromStatus, targetStatus, opts.changedBy, opts.note || null]
    );

    // 7. Persist notification and emit real-time alerts on order confirmation
    if (targetStatus === "confirmed") {
      try {
        const compRes = await client.query(
          `SELECT c.id as company_id, c.subdomain_url FROM public.companies c
           WHERE c.schema_name = $1 OR c.id = (SELECT company_id FROM "${schema}".online_orders WHERE id = $2)
           LIMIT 1`,
          [schema, orderId]
        );
        const compId = compRes.rows[0]?.company_id || order.company_id || 0;
        const compName = compRes.rows[0]?.subdomain_url || schema.replace(/^tenant_/, "");
        const { createAndBroadcastOrderConfirmedNotification } = await import("./orderNotificationService");
        await createAndBroadcastOrderConfirmedNotification(client, schema, compId, compName, {
          orderId,
          orderNo: order.order_no,
          totalAmount: order.total_amount,
        });
      } catch (emitErr) {
        console.error("[OrderStateMachine] Failed to persist/emit order confirmed notification:", emitErr);
      }
    }
  }

  /**
   * Transition payment_status of an online order with row-level locking,
   * audit logging, and chained order status side effects.
   */
  public async transitionPaymentStatus(
    client: PoolClient,
    schema: string,
    orderId: number,
    toStatus: string,
    opts: TransitionOptions
  ): Promise<void> {
    const targetStatus = toStatus as PaymentStatus;

    // 1. Row-level lock on online_orders
    const orderRes = await client.query(
      `SELECT id, order_no, order_status, payment_status, payment_method
       FROM "${schema}".online_orders
       WHERE id = $1
       FOR UPDATE`,
      [orderId]
    );

    if (!orderRes.rowCount) {
      throw new OrderTransitionError(
        orderId,
        "unknown",
        toStatus,
        "Order not found",
        "payment"
      );
    }

    const order = orderRes.rows[0];
    const fromStatus = order.payment_status as PaymentStatus;

    // 2. Idempotent no-op guard
    if (fromStatus === targetStatus) {
      console.warn(
        `[OrderStateMachine] Order #${orderId} is already in payment_status '${toStatus}'. Skipping transition.`
      );
      return;
    }

    // Edge case: Late payment arrived for an auto-cancelled/failed order
    if (targetStatus === "paid" && (order.order_status === "cancelled" || order.order_status === "payment_failed")) {
      console.warn(
        `[LatePayment] Payment confirmation arrived for auto-cancelled/failed Order #${orderId} (current order_status: '${order.order_status}')`
      );
      await client.query(
        `UPDATE "${schema}".online_orders
         SET payment_status = 'paid',
             updated_by = $1,
             updated_at = NOW()
         WHERE id = $2`,
        [opts.changedBy, orderId]
      );
      await client.query(
        `INSERT INTO "${schema}".online_order_status_history
           (order_id, status_type, from_status, to_status, changed_by, note, created_at)
         VALUES ($1, 'payment', $2, 'paid', $3, $4, NOW())`,
        [
          orderId,
          fromStatus,
          opts.changedBy,
          `FLAGGED FOR MANUAL REVIEW: Late payment captured after order was auto-cancelled/failed (${opts.note || ""})`,
        ]
      );
      return;
    }

    // 3. Adjacency map validation
    const allowedTargets = PAYMENT_STATUS_TRANSITIONS[fromStatus] || [];
    if (!allowedTargets.includes(targetStatus)) {
      throw new OrderTransitionError(
        orderId,
        fromStatus,
        toStatus,
        `Payment transition from '${fromStatus}' to '${toStatus}' is not allowed. Valid targets: [${allowedTargets.join(", ")}]`,
        "payment"
      );
    }

    // 4. Update online_orders
    await client.query(
      `UPDATE "${schema}".online_orders
       SET payment_status = $1,
           updated_by = $2,
           updated_at = NOW()
       WHERE id = $3`,
      [targetStatus, opts.changedBy, orderId]
    );

    // 5. Insert audit history
    await client.query(
      `INSERT INTO "${schema}".online_order_status_history
         (order_id, status_type, from_status, to_status, changed_by, note, created_at)
       VALUES ($1, 'payment', $2, $3, $4, $5, NOW())`,
      [orderId, fromStatus, targetStatus, opts.changedBy, opts.note || null]
    );

    // 6. Chained side effects:
    // - pending -> paid: if order_status is still 'placed', auto-confirm order
    if (targetStatus === "paid" && order.order_status === "placed") {
      await this.transitionOrderStatus(client, schema, orderId, "confirmed", {
        changedBy: opts.changedBy,
        note: opts.note || "Auto-confirmed via payment captured",
      });
    }

    // - -> failed: if order_status is 'placed', auto-set payment_failed
    if (targetStatus === "failed" && order.order_status === "placed") {
      await this.transitionOrderStatus(client, schema, orderId, "payment_failed", {
        changedBy: opts.changedBy,
        note: opts.note || "Auto-updated to payment_failed via payment failure",
      });
    }
  }

  /**
   * Transition delivery_status of an online order with row-level locking,
   * audit logging, and chained order status side effects.
   */
  public async transitionDeliveryStatus(
    client: PoolClient,
    schema: string,
    orderId: number,
    toStatus: string,
    opts: TransitionOptions
  ): Promise<void> {
    const targetStatus = toStatus as DeliveryStatus;

    // 1. Row-level lock on online_orders
    const orderRes = await client.query(
      `SELECT id, order_no, order_status, delivery_status, payment_method, payment_status
       FROM "${schema}".online_orders
       WHERE id = $1
       FOR UPDATE`,
      [orderId]
    );

    if (!orderRes.rowCount) {
      throw new OrderTransitionError(
        orderId,
        "unknown",
        toStatus,
        "Order not found",
        "delivery"
      );
    }

    const order = orderRes.rows[0];
    const fromStatus = order.delivery_status as DeliveryStatus;

    // 2. Idempotent no-op guard
    if (fromStatus === targetStatus) {
      console.warn(
        `[OrderStateMachine] Order #${orderId} is already in delivery_status '${toStatus}'. Skipping transition.`
      );
      return;
    }

    // 3. Adjacency map validation (with optional forward fast-forward for carrier webhooks)
    const allowedTargets = DELIVERY_STATUS_TRANSITIONS[fromStatus] || [];
    const canFastForward =
      Boolean(opts.allowFastForward) &&
      fromStatus !== "rto" &&
      DELIVERY_FORWARD_RANK[targetStatus] > DELIVERY_FORWARD_RANK[fromStatus];

    if (!allowedTargets.includes(targetStatus) && !canFastForward) {
      throw new OrderTransitionError(
        orderId,
        fromStatus,
        toStatus,
        `Delivery transition from '${fromStatus}' to '${toStatus}' is not allowed. Valid targets: [${allowedTargets.join(", ")}]`,
        "delivery"
      );
    }

    // 4. Update online_orders
    await client.query(
      `UPDATE "${schema}".online_orders
       SET delivery_status = $1,
           updated_by = $2,
           updated_at = NOW()
       WHERE id = $3`,
      [targetStatus, opts.changedBy, orderId]
    );

    // 5. Insert audit history
    await client.query(
      `INSERT INTO "${schema}".online_order_status_history
         (order_id, status_type, from_status, to_status, changed_by, note, created_at)
       VALUES ($1, 'delivery', $2, $3, $4, $5, NOW())`,
      [orderId, fromStatus, targetStatus, opts.changedBy, opts.note || null]
    );

    // 6. Chained side effects: bridge order_status cleanly through intermediate steps if skipped
    const targetOrderChain: OrderStatus | null =
      targetStatus === "picked_up" || targetStatus === "in_transit"
        ? "shipped"
        : targetStatus === "out_for_delivery" || targetStatus === "failed_delivery"
          ? "out_for_delivery"
          : targetStatus === "delivered"
            ? "delivered"
            : targetStatus === "rto" && order.order_status === "packed"
              ? "shipped"
              : null;

    if (targetOrderChain) {
      const bridgeOrder: OrderStatus[] = ["packed", "shipped", "out_for_delivery", "delivered"];
      const currentIdx = bridgeOrder.indexOf(order.order_status as OrderStatus);
      const targetIdx = bridgeOrder.indexOf(targetOrderChain);

      if (currentIdx !== -1 && targetIdx > currentIdx) {
        for (let i = currentIdx + 1; i <= targetIdx; i++) {
          const nextOrderStatus = bridgeOrder[i];
          await this.transitionOrderStatus(client, schema, orderId, nextOrderStatus, {
            changedBy: opts.changedBy,
            note:
              nextOrderStatus === targetOrderChain && opts.note
                ? opts.note
                : `Auto-progressed order status to '${nextOrderStatus}' via delivery update '${targetStatus}'`,
          });
          order.order_status = nextOrderStatus;
        }
      }
    }

    // - -> rto: Route to reverse verification / RTO tracking
    // Do NOT force immediate transition to 'returned' until package is physically received and passes/fails QC.

    if (targetStatus === "rto") {
      console.info(
        `[OrderStateMachine] Order #${orderId} delivery status transitioned to 'rto'. Parcel is returning to origin; awaiting physical warehouse receipt and reverse QC verification before stock reversal.`
      );
    }
  }

  /* --------------------------------------------------------------------------
     Private Side Effects Implementations
     -------------------------------------------------------------------------- */

  private async applyOrderSideEffects(
    client: PoolClient,
    schema: string,
    order: any,
    fromStatus: OrderStatus,
    toStatus: OrderStatus,
    opts: TransitionOptions
  ): Promise<void> {
    const orderId = order.id;

    switch (toStatus) {
      case "confirmed": {
        // placed -> confirmed:
        // Only allowed if payment_status is 'paid' OR payment_method is 'cod'
        const isPaid = order.payment_status === "paid";
        const isCod = order.payment_method === "cod";

        if (!isPaid && !isCod) {
          throw new OrderTransitionError(
            orderId,
            fromStatus,
            toStatus,
            `Order can only be confirmed if payment_status is 'paid' or payment_method is 'cod' (Current payment_status: '${order.payment_status}', payment_method: '${order.payment_method}')`,
            "order"
          );
        }

        // Convert this order's 'held' inventory_reservations rows to 'converted' (permanent stock deduction)
        await client.query(
          `UPDATE "${schema}".inventory_reservations
           SET status = 'converted'
           WHERE order_ref_id = $1 AND status = 'held'`,
          [orderId]
        );
        break;
      }

      case "cancelled": {
        // -> cancelled:
        // 1. Release all reservations ('held' and 'converted') for this order back to 'released' (D-10)
        await releaseOrderReservations(client, schema, orderId);

        // Mark unfulfilled line items as cancelled
        await client.query(
          `UPDATE "${schema}".online_order_items
           SET fulfillment_status = 'cancelled'
           WHERE order_id = $1 AND fulfillment_status IN ('pending', 'reserved', 'allocated')`,
          [orderId]
        );

        // 2. If payment_status was 'paid', initiate Razorpay refund
        if (order.payment_status === "paid") {
          // Fetch the original captured/authorized payment transaction details
          const paymentRes = await client.query(
            `SELECT id, gateway, gateway_order_id, gateway_payment_id, amount, status, raw_response
             FROM "${schema}".online_order_payments
             WHERE order_id = $1 AND gateway_payment_id IS NOT NULL
             ORDER BY (CASE WHEN status = 'captured' THEN 1 ELSE 2 END), created_at DESC
             LIMIT 1`,
            [orderId]
          );
          const originalPayment = paymentRes.rows[0] || null;

          // Insert an initial refund tracking row
          const refundInsertRes = await client.query(
            `INSERT INTO "${schema}".online_order_payments
               (order_id, gateway, gateway_order_id, gateway_payment_id, amount, status, method, raw_response, created_at)
             VALUES ($1, 'razorpay', $2, $3, $4, 'created', $5, $6, NOW())
             RETURNING id`,
            [
              orderId,
              originalPayment?.gateway_order_id || null,
              originalPayment?.gateway_payment_id || null,
              order.total_amount || 0,
              order.payment_method || "card",
              JSON.stringify({
                intent: "refund",
                reason: opts.note || "Order cancelled by staff/customer",
                initiated_by: opts.changedBy,
                order_total: order.total_amount,
              }),
            ]
          );
          const refundRecordId = refundInsertRes.rows[0]?.id;

          if (originalPayment?.gateway_payment_id) {
            // Fetch tenant Razorpay credentials
            let tenantKeyId: string | null = null;
            let tenantKeySecretEnc: string | null = null;

            const gwRes = await client.query(
              `SELECT key_id, key_secret
               FROM "${schema}".payment_gateway_configs
               WHERE provider = 'razorpay' AND is_active = TRUE
               LIMIT 1`
            );

            if (gwRes.rowCount && gwRes.rows[0].key_id && gwRes.rows[0].key_secret) {
              tenantKeyId = gwRes.rows[0].key_id;
              tenantKeySecretEnc = gwRes.rows[0].key_secret;
            } else {
              // Fallback to legacy ecom_settings
              const legacyRes = await client.query(
                `SELECT gateway_key_id, gateway_key_secret_enc
                 FROM "${schema}".ecom_settings
                 LIMIT 1`
              );
              if (
                legacyRes.rowCount &&
                legacyRes.rows[0].gateway_key_id &&
                legacyRes.rows[0].gateway_key_secret_enc
              ) {
                tenantKeyId = legacyRes.rows[0].gateway_key_id;
                tenantKeySecretEnc = legacyRes.rows[0].gateway_key_secret_enc;
              }
            }

            if (tenantKeyId && tenantKeySecretEnc) {
              try {
                const razorpaySecret = decryptSecret(tenantKeySecretEnc);
                const razorpayClient = new Razorpay({
                  key_id: tenantKeyId,
                  key_secret: razorpaySecret,
                });

                const amountInPaise = Math.round(Number(order.total_amount) * 100);
                const idempotencyKey = `refund_order_${orderId}_${originalPayment.gateway_payment_id}`;

                // Invoke Razorpay Refund API
                const refundPayload: any = {
                  amount: amountInPaise,
                  speed: "normal",
                  notes: {
                    order_id: String(orderId),
                    order_no: String(order.order_no || ""),
                    reason: opts.note || "Order cancelled",
                    idempotency_key: idempotencyKey,
                  },
                };

                const refundRes = await razorpayClient.payments.refund(
                  originalPayment.gateway_payment_id,
                  refundPayload
                );

                // Update refund payment status to 'refunded'
                if (refundRecordId) {
                  await client.query(
                    `UPDATE "${schema}".online_order_payments
                     SET status = 'refunded',
                         raw_response = $1
                     WHERE id = $2`,
                    [
                      JSON.stringify({
                        intent: "refund",
                        refund_id: (refundRes as any)?.id,
                        refund_status: (refundRes as any)?.status,
                        razorpay_response: refundRes,
                        refunded_at: new Date().toISOString(),
                      }),
                      refundRecordId,
                    ]
                  );
                }
              } catch (refundErr: any) {
                console.error(
                  `[OrderStateMachine] Razorpay refund API failed for order #${orderId}:`,
                  refundErr
                );
                // Safe non-blocking error capture: update record to failed without throwing
                if (refundRecordId) {
                  await client.query(
                    `UPDATE "${schema}".online_order_payments
                     SET status = 'failed',
                         raw_response = $1
                     WHERE id = $2`,
                    [
                      JSON.stringify({
                        intent: "refund",
                        refund_failed: true,
                        error: refundErr?.message || String(refundErr),
                        failed_at: new Date().toISOString(),
                      }),
                      refundRecordId,
                    ]
                  );
                }
              }
            } else {
              console.warn(
                `[OrderStateMachine] No active payment gateway credentials found for schema '${schema}'. Refund intent created with status 'created' for manual processing on order #${orderId}.`
              );
            }
          } else {
            console.warn(
              `[OrderStateMachine] No captured gateway payment ID found for order #${orderId}. Refund intent recorded for manual review.`
            );
          }
        }
        break;
      }

      case "payment_failed": {
        // -> payment_failed:
        // Release held reservations back to 'released' immediately
        await releaseOrderReservations(client, schema, orderId);

        // Mark unfulfilled line items as cancelled
        await client.query(
          `UPDATE "${schema}".online_order_items
           SET fulfillment_status = 'cancelled'
           WHERE order_id = $1 AND fulfillment_status IN ('pending', 'reserved')`,
          [orderId]
        );
        break;
      }

      case "packed": {
        // -> packed:
        // Verify all online_order_items have fulfillment_status = 'allocated' before allowing transition
        const itemsRes = await client.query(
          `SELECT id, product_name, fulfillment_status
           FROM "${schema}".online_order_items
           WHERE order_id = $1`,
          [orderId]
        );

        const unallocatedItems = itemsRes.rows.filter(
          (item) => item.fulfillment_status !== "allocated" && item.fulfillment_status !== "fulfilled"
        );

        if (unallocatedItems.length > 0) {
          const itemNames = unallocatedItems
            .map((i) => `"${i.product_name}" (${i.fulfillment_status})`)
            .join(", ");
          throw new OrderTransitionError(
            orderId,
            fromStatus,
            toStatus,
            `Cannot pack order: All items must have fulfillment_status = 'allocated'. Unallocated items: ${itemNames}`,
            "order"
          );
        }
        break;
      }

      case "shipped": {
        // -> shipped:
        // Require an online_order_deliveries row with a non-null awb_number to already exist
        const deliveryRes = await client.query(
          `SELECT id, awb_number, courier_partner
           FROM "${schema}".online_order_deliveries
           WHERE order_id = $1
           LIMIT 1`,
          [orderId]
        );

        if (!deliveryRes.rowCount || !deliveryRes.rows[0].awb_number) {
          throw new OrderTransitionError(
            orderId,
            fromStatus,
            toStatus,
            "Cannot ship order: A delivery shipment record with a valid non-null AWB number must be created prior to shipping.",
            "order"
          );
        }
        break;
      }

      case "delivered": {
        // -> delivered:
        // 1. Ensure online_order_deliveries.delivered_at is populated (preserving webhook timestamp if already set)
        await client.query(
          `UPDATE "${schema}".online_order_deliveries
           SET delivered_at = COALESCE(delivered_at, NOW()),
               updated_at = NOW()
           WHERE order_id = $1`,
          [orderId]
        );

        // 2. If payment_method = 'cod', transition payment_status -> 'paid'
        if (order.payment_method === "cod" && order.payment_status !== "paid") {
          await this.transitionPaymentStatus(client, schema, orderId, "paid", {
            changedBy: opts.changedBy,
            note: opts.note || "COD payment collected upon delivery",
          });
        }

        // 3. Post online sales to stock ledger and deplete FIFO layers (D-9, D-7)
        try {
          await postOnlineOrderToLedger(client, schema, orderId, schema);
        } catch (ledgerErr) {
          console.error(
            `[OrderStateMachine] Error posting order #${orderId} to stock ledger upon delivery:`,
            ledgerErr
          );
        }
        break;
      }

      case "returned": {
        // -> returned:
        // Create reversal note (actual stock reversal happens in separate returns/QC flow)
        console.info(
          `[OrderStateMachine] Order #${orderId} marked as 'returned'. Physical stock QC & reversal should proceed in the returns workflow.`
        );
        break;
      }

      default:
        break;
    }
  }
}

// Export singleton instance methods for direct and clean functional consumption
const stateMachine = new OrderStateMachine();

export const transitionOrderStatus = (
  client: PoolClient,
  schema: string,
  orderId: number,
  toStatus: string,
  opts: TransitionOptions
): Promise<void> => stateMachine.transitionOrderStatus(client, schema, orderId, toStatus, opts);

export const transitionPaymentStatus = (
  client: PoolClient,
  schema: string,
  orderId: number,
  toStatus: string,
  opts: TransitionOptions
): Promise<void> => stateMachine.transitionPaymentStatus(client, schema, orderId, toStatus, opts);

export const transitionDeliveryStatus = (
  client: PoolClient,
  schema: string,
  orderId: number,
  toStatus: string,
  opts: TransitionOptions
): Promise<void> => stateMachine.transitionDeliveryStatus(client, schema, orderId, toStatus, opts);
