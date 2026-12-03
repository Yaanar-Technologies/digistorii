"use client";

import React, { useEffect, useState, useRef } from "react";
import { useRouter } from "next/navigation";
import { io, Socket } from "socket.io-client";
import {
  CheckCircleIcon,
  XMarkIcon,
  ShoppingBagIcon,
  ArrowUturnLeftIcon,
} from "@heroicons/react/24/outline";

export type ToastType = "order_confirmed" | "order_return_requested";

export interface WorkspaceToastNotification {
  id: string; // unique toast id
  type: ToastType;
  orderId: number;
  orderNo: string;
  totalAmount?: number;
  customerName?: string;
  returnId?: number;
  itemCount?: number;
  reason?: string;
  refundAmount?: number;
  createdAt?: string;
  notificationId?: string;
}

interface OrderConfirmedToastProps {
  company: string;
}

export default function OrderConfirmedToast({ company }: OrderConfirmedToastProps) {
  const router = useRouter();
  const [toasts, setToasts] = useState<WorkspaceToastNotification[]>([]);
  const latestKnownIdRef = useRef<number>(0);
  const seenOrderIdsRef = useRef<Set<number>>(new Set());
  const seenReturnIdsRef = useRef<Set<string>>(new Set());

  const markNotificationRead = async (orderId: number, notificationId?: string) => {
    try {
      const targetId = notificationId || orderId;
      await fetch(`/api/notifications/${targetId}/read`, {
        method: "PATCH",
        headers: {
          "x-tenant": company,
        },
      });
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("notification:read", {
            detail: { orderId, notificationId },
          })
        );
      }
    } catch (err) {
      console.error("Failed to mark notification as read from toast:", err);
    }
  };

  // Function to show confirmed order notification toast
  const addConfirmedToast = (order: {
    orderId: number;
    orderNo: string;
    totalAmount?: number | string;
    customerName?: string;
    createdAt?: string;
    notificationId?: string;
    notification_id?: string;
  }) => {
    const numId = Number(order.orderId);
    if (!numId || seenOrderIdsRef.current.has(numId)) return;

    seenOrderIdsRef.current.add(numId);
    if (numId > latestKnownIdRef.current) {
      latestKnownIdRef.current = numId;
    }

    const toastItem: WorkspaceToastNotification = {
      id: `confirmed-${numId}-${Date.now()}`,
      type: "order_confirmed",
      orderId: numId,
      orderNo: order.orderNo,
      totalAmount: Number(order.totalAmount || 0),
      customerName: order.customerName,
      createdAt: order.createdAt || new Date().toISOString(),
      notificationId: order.notificationId || order.notification_id,
    };

    setToasts((prev) => [toastItem, ...prev.slice(0, 4)]);

    // Dispatch global window event for order list / detail pages to auto-refresh
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("order:confirmed", {
          detail: { company, orderId: numId, orderNo: order.orderNo },
        })
      );
    }

    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== toastItem.id));
    }, 9000);
  };

  // Function to show return requested notification toast
  const addReturnToast = (ret: {
    orderId: number;
    orderNo: string;
    returnId: number;
    itemCount?: number;
    reason?: string;
    refundAmount?: number | string;
    customerName?: string;
    createdAt?: string;
    notificationId?: string;
    notification_id?: string;
  }) => {
    const numOrderId = Number(ret.orderId);
    const numReturnId = Number(ret.returnId);
    const returnKey = `return-${numReturnId || numOrderId}`;
    if (seenReturnIdsRef.current.has(returnKey)) return;
    seenReturnIdsRef.current.add(returnKey);

    const toastItem: WorkspaceToastNotification = {
      id: `${returnKey}-${Date.now()}`,
      type: "order_return_requested",
      orderId: numOrderId,
      orderNo: ret.orderNo,
      returnId: numReturnId,
      itemCount: Number(ret.itemCount || 1),
      reason: ret.reason || "Return requested",
      refundAmount: ret.refundAmount ? Number(ret.refundAmount) : 0,
      customerName: ret.customerName,
      createdAt: ret.createdAt || new Date().toISOString(),
      notificationId: ret.notificationId || ret.notification_id,
    };

    setToasts((prev) => [toastItem, ...prev.slice(0, 4)]);

    // Dispatch global window event for order list / detail pages to auto-refresh
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("order:return_requested", {
          detail: { company, orderId: numOrderId, orderNo: ret.orderNo, returnId: numReturnId },
        })
      );
    }

    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== toastItem.id));
    }, 9000);
  };

  const removeToast = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  const handleOrderNoClick = (e: React.MouseEvent, toast: WorkspaceToastNotification) => {
    e.stopPropagation();
    markNotificationRead(toast.orderId, toast.notificationId);
    removeToast(toast.id);
    router.push(`/${company}/workspace/ecom-orders/${toast.orderId}`);
  };

  const handleBodyClick = (toast: WorkspaceToastNotification) => {
    markNotificationRead(toast.orderId, toast.notificationId);
    removeToast(toast.id);
    if (toast.type === "order_return_requested") {
      router.push(`/${company}/workspace/ecom-orders/${toast.orderId}`);
    } else {
      router.push(`/${company}/workspace/ecom-orders`);
    }
  };

  useEffect(() => {
    if (!company) return;

    let socket: Socket | null = null;

    try {
      socket = io({
        reconnection: true,
        reconnectionDelay: 2000,
        reconnectionAttempts: 10,
        withCredentials: true,
      });

      socket.on("connect", () => {
        socket?.emit("join_company", company);
        socket?.emit("join_company_room", company);
      });

      // Confirmed order event
      socket.on("order:confirmed", (data: any) => {
        if (!data) return;
        if (data.company && data.company.toLowerCase() !== company.toLowerCase()) {
          return;
        }
        addConfirmedToast(data);
      });

      // Return requested event
      socket.on("order:return_requested", (data: any) => {
        if (!data) return;
        if (data.company && data.company.toLowerCase() !== company.toLowerCase()) {
          return;
        }
        addReturnToast(data);
      });
    } catch (err) {
      console.warn("[OrderConfirmedToast] Socket.IO connection failed, using polling fallback:", err);
    }

    // Initialize latestKnownId from backend
    let isCancelled = false;
    const fetchLatest = async () => {
      try {
        const res = await fetch(`/api/${company}/ecom/orders/latest-confirmed`);
        if (res.ok) {
          const data = await res.json();
          if (data.success && !isCancelled) {
            const initialId = Number(data.latestId || 0);
            if (initialId > latestKnownIdRef.current) {
              latestKnownIdRef.current = initialId;
            }
            if (Array.isArray(data.returns)) {
              data.returns.forEach((ret: any) => {
                const retKey = `return-${ret.return_id || ret.id || ret.order_id}`;
                seenReturnIdsRef.current.add(retKey);
              });
            }
          }
        }
      } catch {
        // Ignore initialization fetch error
      }
    };
    fetchLatest();

    // Polling fallback every 15 seconds
    const interval = setInterval(async () => {
      if (isCancelled) return;
      try {
        const url = latestKnownIdRef.current > 0
          ? `/api/${company}/ecom/orders/latest-confirmed?afterId=${latestKnownIdRef.current}`
          : `/api/${company}/ecom/orders/latest-confirmed`;

        const res = await fetch(url);
        if (res.ok) {
          const data = await res.json();
          if (data.success) {
            if (Array.isArray(data.orders)) {
              data.orders.forEach((ord: any) => {
                addConfirmedToast({
                  orderId: ord.id,
                  orderNo: ord.order_no,
                  totalAmount: ord.total_amount,
                  customerName: ord.customer_name,
                  createdAt: ord.created_at,
                });
              });
            }
            if (Array.isArray(data.returns)) {
              data.returns.forEach((ret: any) => {
                addReturnToast({
                  orderId: ret.order_id,
                  orderNo: ret.order_no,
                  returnId: ret.return_id || ret.id,
                  itemCount: ret.item_count,
                  reason: ret.return_reason,
                  refundAmount: ret.refund_amount,
                  customerName: ret.customer_name,
                  createdAt: ret.created_at,
                });
              });
            }
            if (data.latestId && Number(data.latestId) > latestKnownIdRef.current) {
              latestKnownIdRef.current = Number(data.latestId);
            }
          }
        }
      } catch {
        // Ignore background polling errors
      }
    }, 15000);

    return () => {
      isCancelled = true;
      clearInterval(interval);
      if (socket) {
        socket.disconnect();
      }
    };
  }, [company]);

  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="assertive"
      className="fixed top-5 right-5 z-[9999] flex flex-col gap-3 max-w-sm w-full pointer-events-none"
    >
      {toasts.map((toast) => {
        const isReturn = toast.type === "order_return_requested";

        return (
          <div
            key={toast.id}
            onClick={() => handleBodyClick(toast)}
            className={`pointer-events-auto flex items-start gap-3 p-4 bg-white dark:bg-gray-800 rounded-2xl border shadow-xl hover:shadow-2xl transition-all cursor-pointer transform translate-y-0 animate-in fade-in slide-in-from-top-4 duration-300 group ${
              isReturn
                ? "border-rose-300 dark:border-rose-600/40 shadow-rose-500/10 hover:border-rose-400"
                : "border-emerald-300 dark:border-emerald-600/40 shadow-emerald-500/10 hover:border-emerald-400"
            }`}
            role="alert"
          >
            {/* Status Icon */}
            <div
              className={`shrink-0 p-2 rounded-xl mt-0.5 ${
                isReturn
                  ? "bg-rose-100 dark:bg-rose-950/80 text-rose-600 dark:text-rose-400"
                  : "bg-emerald-100 dark:bg-emerald-950/80 text-emerald-600 dark:text-emerald-400"
              }`}
            >
              {isReturn ? (
                <ArrowUturnLeftIcon className="w-5 h-5" />
              ) : (
                <CheckCircleIcon className="w-5 h-5" />
              )}
            </div>

            {/* Content */}
            <div className="flex-1 min-w-0 pr-1">
              <div className="flex items-center justify-between gap-1">
                <span
                  className={`text-xs font-bold tracking-wide uppercase ${
                    isReturn
                      ? "text-rose-700 dark:text-rose-300"
                      : "text-gray-900 dark:text-gray-100"
                  }`}
                >
                  {isReturn ? "Return Requested!" : "New Order Confirmed!"}
                </span>
                <span className="text-[10px] text-gray-400 dark:text-gray-500">Just now</span>
              </div>

              {isReturn ? (
                <p className="text-xs text-gray-600 dark:text-gray-300 mt-1">
                  Return requested for{" "}
                  <button
                    type="button"
                    onClick={(e) => handleOrderNoClick(e, toast)}
                    className="font-mono font-bold text-rose-600 dark:text-rose-400 underline underline-offset-2 hover:text-rose-800 dark:hover:text-rose-300 transition-colors cursor-pointer"
                    title="View order return details"
                  >
                    {toast.orderNo}
                  </button>{" "}
                  ({toast.itemCount || 1} item{(toast.itemCount || 1) > 1 ? "s" : ""}: {toast.reason})
                </p>
              ) : (
                <p className="text-xs text-gray-600 dark:text-gray-300 mt-1">
                  Order{" "}
                  <button
                    type="button"
                    onClick={(e) => handleOrderNoClick(e, toast)}
                    className="font-mono font-bold text-indigo-600 dark:text-indigo-400 underline underline-offset-2 hover:text-indigo-800 dark:hover:text-indigo-300 transition-colors cursor-pointer"
                    title="View specific order details"
                  >
                    {toast.orderNo}
                  </button>{" "}
                  has been confirmed and is ready for packing.
                </p>
              )}

              <div className="flex items-center justify-between text-2xs text-gray-500 dark:text-gray-400 mt-2 pt-2 border-t border-gray-100 dark:border-gray-700/60">
                {toast.customerName ? (
                  <span className="truncate max-w-[140px] font-medium">Customer: {toast.customerName}</span>
                ) : (
                  <span className="font-medium">Online Storefront</span>
                )}
                {isReturn && (toast.refundAmount || 0) > 0 ? (
                  <span className="font-bold text-rose-600 dark:text-rose-400 font-mono">
                    Refund: Rs. {Number(toast.refundAmount).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                  </span>
                ) : !isReturn && (toast.totalAmount || 0) > 0 ? (
                  <span className="font-bold text-emerald-600 dark:text-emerald-400 font-mono">
                    Rs. {Number(toast.totalAmount).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                  </span>
                ) : null}
              </div>
            </div>

            {/* Dismiss button */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                removeToast(toast.id);
              }}
              className="shrink-0 p-1 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
              title="Dismiss notification"
            >
              <XMarkIcon className="w-4 h-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
