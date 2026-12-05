"use client";

import React, { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import ArrowLeftIcon from "@heroicons/react/24/outline/ArrowLeftIcon";
import ArrowUturnLeftIcon from "@heroicons/react/24/outline/ArrowUturnLeftIcon";
import ShoppingBagIcon from "@heroicons/react/24/outline/ShoppingBagIcon";
import ExclamationTriangleIcon from "@heroicons/react/24/outline/ExclamationTriangleIcon";
import CheckIcon from "@heroicons/react/24/outline/CheckIcon";
import EnvelopeIcon from "@heroicons/react/24/outline/EnvelopeIcon";
import EnvelopeOpenIcon from "@heroicons/react/24/outline/EnvelopeOpenIcon";
import Link from "next/link";

type NotificationItem = {
  id: string;
  type: string;
  title: string;
  message: string;
  metadata: {
    variant_id?: number;
    product_id?: number;
    sku?: string;
    current_qty?: number;
    threshold?: number;
    order_id?: number;
    order_no?: string;
    customer_name?: string;
    total_amount?: number;
    target_route?: string;
    list_route?: string;
    return_id?: number;
    item_count?: number;
    reason?: string;
    refund_amount?: number;
  };
  created_at: string;
  is_read: boolean;
  read_at: string | null;
};

type Pagination = {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
};

export default function NotificationsPage() {
  const pathname = usePathname();
  const router = useRouter();
  const company = pathname.split("/")[1] || "";

  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [pagination, setPagination] = useState<Pagination>({
    page: 1,
    limit: 20,
    total: 0,
    totalPages: 1,
  });
  const [filter, setFilter] = useState<"all" | "unread" | "read">("all");
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);

  const fetchNotifications = async (pageNumber = 1) => {
    try {
      setLoading(true);
      let url = `/api/notifications?page=${pageNumber}&limit=20`;
      if (filter === "unread") url += "&read=false";
      if (filter === "read") url += "&read=true";

      const res = await fetch(url, {
        headers: {
          "x-tenant": company,
        },
      });
      const result = await res.json();
      if (result.success) {
        setNotifications(result.data || []);
        setPagination(result.pagination);
      }
    } catch (error) {
      console.error("Failed to fetch notifications:", error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchNotifications(1);
  }, [filter]);

  // Live real-time update when returns or orders are confirmed/requested
  useEffect(() => {
    const handleLiveRefresh = () => {
      fetchNotifications(pagination.page);
    };

    window.addEventListener("order:return_requested", handleLiveRefresh);
    window.addEventListener("order:confirmed", handleLiveRefresh);
    window.addEventListener("notification:new", handleLiveRefresh);
    return () => {
      window.removeEventListener("order:return_requested", handleLiveRefresh);
      window.removeEventListener("order:confirmed", handleLiveRefresh);
      window.removeEventListener("notification:new", handleLiveRefresh);
    };
  }, [pagination.page]);

  const handleCardClick = (n: NotificationItem) => {
    if (!n.is_read) {
      handleMarkAsRead(n.id);
    }
    if (n.metadata?.target_route) {
      router.push(n.metadata.target_route);
    } else if (n.metadata?.order_id) {
      router.push(`/${company}/workspace/ecom-orders/${n.metadata.order_id}`);
    } else if (n.metadata?.sku) {
      router.push(`/${company}/workspace/inventory/image-master-v2`);
    }
  };

  const handleMarkAsRead = async (id: string) => {
    try {
      setActionLoading(true);
      const res = await fetch(`/api/notifications/${id}/read`, {
        method: "PATCH",
        headers: {
          "x-tenant": company,
        },
      });
      const result = await res.json();
      if (result.success) {
        setNotifications((prev) =>
          prev.map((n) => (n.id === id ? { ...n, is_read: true, read_at: new Date().toISOString() } : n))
        );
      }
    } catch (error) {
      console.error("Failed to mark notification as read:", error);
    } finally {
      setActionLoading(false);
    }
  };

  const handleMarkAllAsRead = async () => {
    try {
      setActionLoading(true);
      const res = await fetch("/api/notifications", {
        method: "PATCH",
        headers: {
          "x-tenant": company,
        },
      });
      const result = await res.json();
      if (result.success) {
        setNotifications((prev) =>
          prev.map((n) => ({ ...n, is_read: true, read_at: new Date().toISOString() }))
        );
      }
    } catch (error) {
      console.error("Failed to mark all as read:", error);
    } finally {
      setActionLoading(false);
    }
  };

  const formatDate = (dateStr: string) => {
    const d = new Date(dateStr);
    return d.toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    });
  };

  return (
    <div className="p-6 md:p-10 max-w-5xl mx-auto space-y-8 font-sans">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-gray-900 dark:text-white">Notifications Inbox</h1>
          <p className="text-sm text-gray-500 mt-1 dark:text-gray-400">
            Monitor low stock alerts and store notifications in real-time.
          </p>
        </div>

        <div className="flex items-center gap-3">
          {notifications.some((n) => !n.is_read) && (
            <button
              onClick={handleMarkAllAsRead}
              disabled={actionLoading}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-blue-600 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors border border-blue-200 disabled:opacity-50"
            >
              <CheckIcon className="w-4 h-4" />
              Mark All as Read
            </button>
          )}

          <Link
            className="inline-flex items-center gap-2 px-3 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
            href={`/${company}/workspace`}
          >
            <ArrowLeftIcon className="w-4 h-4 text-gray-500" />
            Dashboard
          </Link>
        </div>
      </div>

      <div className="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden dark:bg-gray-950 dark:border-gray-800">
        {/* Filters */}
        <div className="flex border-b border-gray-200 dark:border-gray-800 px-6 py-4 bg-gray-50 dark:bg-gray-900/50 justify-between items-center">
          <div className="flex gap-2">
            {(["all", "unread", "read"] as const).map((t) => (
              <button
                key={t}
                onClick={() => setFilter(t)}
                className={`px-4 py-1.5 rounded-lg text-sm font-semibold capitalize transition-all ${filter === t
                    ? "bg-blue-600 text-white"
                    : "text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800"
                  }`}
              >
                {t}
              </button>
            ))}
          </div>
          <span className="text-xs font-semibold text-gray-500">
            Total: {pagination.total}
          </span>
        </div>

        {/* Notification List */}
        {loading ? (
          <div className="p-12 text-center text-gray-500">Loading notifications...</div>
        ) : notifications.length === 0 ? (
          <div className="p-16 text-center text-gray-500">
            <EnvelopeOpenIcon className="w-12 h-12 text-gray-300 mx-auto mb-4" />
            <p className="text-lg font-semibold">Inbox is empty</p>
            <p className="text-sm mt-1 text-gray-400">You don't have any notifications at the moment.</p>
          </div>
        ) : (
          <div className="divide-y divide-gray-150 dark:divide-gray-800">
            {notifications.map((n) => {
              const isReturn = n.type === "order_return_requested" || Boolean(n.metadata?.return_id);
              const isOrder = !isReturn && (n.type === "order_confirmed" || Boolean(n.metadata?.order_id || n.metadata?.order_no));

              return (
              <div
                key={n.id}
                onClick={() => handleCardClick(n)}
                className={`p-5 md:p-6 flex items-start gap-4 transition-colors cursor-pointer group ${
                  !n.is_read
                    ? isReturn
                      ? "bg-rose-50/40 dark:bg-rose-950/25 hover:bg-rose-50/80 dark:hover:bg-rose-950/40"
                      : "bg-blue-50/30 dark:bg-blue-900/20 hover:bg-blue-50/70 dark:hover:bg-blue-900/30"
                    : "hover:bg-gray-50/80 dark:hover:bg-gray-900/40 opacity-90 hover:opacity-100"
                }`}
              >
                {/* Icon Badge */}
                <div className="relative shrink-0 mt-0.5">
                  {isReturn ? (
                    <div className="w-10 h-10 rounded-xl bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center shadow-xs">
                      <ArrowUturnLeftIcon className="w-5 h-5" />
                    </div>
                  ) : isOrder ? (
                    <div className="w-10 h-10 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shadow-xs">
                      <ShoppingBagIcon className="w-5 h-5" />
                    </div>
                  ) : (
                    <div className="w-10 h-10 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 flex items-center justify-center shadow-xs">
                      <ExclamationTriangleIcon className="w-5 h-5" />
                    </div>
                  )}

                  {!n.is_read && (
                    <span className="absolute -top-1 -right-1 flex h-3 w-3">
                      <span className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${
                        isReturn ? "bg-rose-400" : "bg-blue-400"
                      }`}></span>
                      <span className={`relative inline-flex rounded-full h-3 w-3 ${
                        isReturn ? "bg-rose-600" : "bg-blue-600"
                      }`}></span>
                    </span>
                  )}
                </div>

                <div className="flex-grow space-y-1">
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex items-center gap-2">
                      <h3 className={`text-sm ${
                        !n.is_read
                          ? isReturn
                            ? "font-bold text-rose-800 dark:text-rose-300"
                            : "font-bold text-gray-900 dark:text-white"
                          : "font-semibold text-gray-700 dark:text-gray-300"
                      }`}>
                        {isReturn ? "Return Requested" : n.title}
                      </h3>
                      {isReturn && (
                        <span className="px-2 py-0.5 text-2xs font-semibold rounded-full bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-400 border border-rose-200 dark:border-rose-800">
                          Reverse Logistics
                        </span>
                      )}
                    </div>
                    <span className="text-xs text-gray-400 font-mono">
                      {formatDate(n.created_at)}
                    </span>
                  </div>
                  <p className="text-sm text-gray-600 dark:text-gray-400">{n.message}</p>

                  {/* Low Stock Metadata */}
                  {n.metadata && n.metadata.sku && (
                    <div className="mt-2 text-xs flex gap-4 text-gray-500 bg-gray-100 dark:bg-gray-900 p-2 rounded-lg w-max font-mono">
                      <span>SKU: <strong className="text-gray-700 dark:text-gray-300">{n.metadata.sku}</strong></span>
                      <span>Stock: <strong className="text-red-500">{n.metadata.current_qty}</strong></span>
                      <span>Threshold: <strong className="text-gray-700 dark:text-gray-300">{n.metadata.threshold}</strong></span>
                    </div>
                  )}

                  {/* Return Requested Metadata */}
                  {isReturn && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-3">
                      <Link
                        href={`/${company}/workspace/ecom-orders/${n.metadata.order_id}`}
                        onClick={() => !n.is_read && handleMarkAsRead(n.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300 text-xs font-mono font-bold border border-rose-200 dark:border-rose-800 transition-colors"
                        title="View specific order return detail"
                      >
                        <ArrowUturnLeftIcon className="w-3.5 h-3.5" />
                        Order #{n.metadata.order_no || n.metadata.order_id} →
                      </Link>

                      <Link
                        href={`/${company}/workspace/ecom-orders`}
                        onClick={() => !n.is_read && handleMarkAsRead(n.id)}
                        className="text-xs text-gray-500 hover:text-gray-800 dark:hover:text-gray-200 underline"
                      >
                        All Orders
                      </Link>

                      {n.metadata.item_count && (
                        <span className="text-xs text-gray-600 dark:text-gray-300 font-medium">
                          {n.metadata.item_count} item{n.metadata.item_count > 1 ? "s" : ""}
                        </span>
                      )}

                      {n.metadata.reason && (
                        <span className="text-xs text-gray-500 dark:text-gray-400 italic">
                          Reason: {n.metadata.reason}
                        </span>
                      )}

                      {Number(n.metadata.refund_amount) > 0 && (
                        <span className="text-xs font-bold text-rose-600 dark:text-rose-400 font-mono">
                          Est. Refund: Rs. {Number(n.metadata.refund_amount).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                        </span>
                      )}

                      {n.metadata.customer_name && (
                        <span className="text-xs text-gray-500 dark:text-gray-400">
                          Customer: <strong className="text-gray-700 dark:text-gray-300">{n.metadata.customer_name}</strong>
                        </span>
                      )}
                    </div>
                  )}

                  {/* Confirmed Order Metadata */}
                  {isOrder && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-3">
                      <Link
                        href={`/${company}/workspace/ecom-orders/${n.metadata.order_id}`}
                        onClick={() => !n.is_read && handleMarkAsRead(n.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300 text-xs font-mono font-bold border border-indigo-200 dark:border-indigo-800 transition-colors"
                        title="View specific order detail"
                      >
                        Order #{n.metadata.order_no || n.metadata.order_id} →
                      </Link>

                      <Link
                        href={`/${company}/workspace/ecom-orders`}
                        onClick={() => !n.is_read && handleMarkAsRead(n.id)}
                        className="text-xs text-gray-500 hover:text-gray-800 dark:hover:text-gray-200 underline"
                      >
                        All Orders
                      </Link>

                      {Number(n.metadata.total_amount) > 0 && (
                        <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400 font-mono">
                          Rs. {Number(n.metadata.total_amount).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                        </span>
                      )}

                      {n.metadata.customer_name && (
                        <span className="text-xs text-gray-500 dark:text-gray-400">
                          Customer: <strong className="text-gray-700 dark:text-gray-300">{n.metadata.customer_name}</strong>
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {!n.is_read && (
                  <button
                    onClick={() => handleMarkAsRead(n.id)}
                    disabled={actionLoading}
                    className="p-1 hover:bg-gray-200 rounded-full transition-colors text-blue-600 dark:hover:bg-gray-800"
                    title="Mark as read"
                  >
                    <CheckIcon className="w-5 h-5" />
                  </button>
                )}
              </div>
            );
          })}
          </div>
        )}

        {/* Pagination */}
        {pagination.totalPages > 1 && (
          <div className="flex items-center justify-between border-t border-gray-200 dark:border-gray-800 px-6 py-4 bg-gray-50 dark:bg-gray-900/50">
            <button
              onClick={() => fetchNotifications(pagination.page - 1)}
              disabled={pagination.page === 1 || loading}
              className="px-4 py-2 border border-gray-300 rounded-lg text-sm font-semibold bg-white hover:bg-gray-50 disabled:opacity-50 dark:bg-gray-950 dark:border-gray-850 dark:text-white"
            >
              Previous
            </button>
            <span className="text-sm font-semibold text-gray-500">
              Page {pagination.page} of {pagination.totalPages}
            </span>
            <button
              onClick={() => fetchNotifications(pagination.page + 1)}
              disabled={pagination.page === pagination.totalPages || loading}
              className="px-4 py-2 border border-gray-300 rounded-lg text-sm font-semibold bg-white hover:bg-gray-50 disabled:opacity-50 dark:bg-gray-950 dark:border-gray-850 dark:text-white"
            >
              Next
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
