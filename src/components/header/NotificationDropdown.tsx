"use client";

import Link from "next/link";
import React, { useState, useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useUser } from "@/context/CurrentUserContext";
import { io, Socket } from "socket.io-client";
import { Dropdown } from "../ui/dropdown/Dropdown";
import {
  BellIcon,
  CheckIcon,
  ShoppingBagIcon,
  ArrowUturnLeftIcon,
  ExclamationTriangleIcon,
  EnvelopeOpenIcon,
  ChevronRightIcon,
} from "@heroicons/react/24/outline";

export interface NotificationDropdownItem {
  id: string;
  type: string;
  title: string;
  message: string;
  metadata: {
    order_id?: number;
    order_no?: string;
    customer_name?: string;
    total_amount?: number;
    return_id?: number;
    item_count?: number;
    reason?: string;
    refund_amount?: number;
    sku?: string;
    current_qty?: number;
    threshold?: number;
    target_route?: string;
    list_route?: string;
  };
  created_at: string;
  is_read: boolean;
  read_at?: string | null;
}

export default function NotificationDropdown() {
  const { user } = useUser();
  const router = useRouter();
  const pathname = usePathname();
  const company = pathname.split("/")[1] || "";

  const [isOpen, setIsOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifications, setNotifications] = useState<NotificationDropdownItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);

  // Fetch unread count
  const fetchUnreadCount = async () => {
    try {
      const res = await fetch("/api/notifications/unread-count", {
        headers: { "x-tenant": company },
      });
      const result = await res.json();
      if (result.success) {
        setUnreadCount(Number(result.unreadCount || 0));
      }
    } catch (error) {
      console.error("Failed to fetch unread count:", error);
    }
  };

  // Fetch recent notifications for dropdown
  const fetchRecentNotifications = async () => {
    try {
      setLoading(true);
      const res = await fetch("/api/notifications?limit=8", {
        headers: { "x-tenant": company },
      });
      const result = await res.json();
      if (result.success && Array.isArray(result.data)) {
        setNotifications(result.data);
      }
    } catch (error) {
      console.error("Failed to fetch recent notifications:", error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!user?.id && !user?.user_id) return;
    const userId = user?.id || user?.user_id;

    fetchUnreadCount();

    // Connect to Socket.IO server
    let socket: Socket | null = null;
    try {
      socket = io({
        reconnection: true,
        reconnectionDelay: 2000,
        withCredentials: true,
      });

      socket.on("connect", () => {
        socket?.emit("join_user_room", userId);
        socket?.emit("join_company", company);
        socket?.emit("join_company_room", company);
      });

      // Low-stock or generic staff notification event
      socket.on("notification:new", (newNotif: any) => {
        setUnreadCount((prev) => prev + 1);
        if (newNotif) {
          setNotifications((prev) => [
            {
              id: newNotif.id || `notif-${Date.now()}`,
              type: newNotif.type || "general",
              title: newNotif.title || "Notification",
              message: newNotif.message || "",
              metadata: typeof newNotif.metadata === "string" ? JSON.parse(newNotif.metadata) : newNotif.metadata || {},
              created_at: newNotif.created_at || new Date().toISOString(),
              is_read: false,
            },
            ...prev.slice(0, 7),
          ]);
        }
      });

      // Real-time confirmed order alert
      socket.on("order:confirmed", (orderData: any) => {
        if (!orderData) return;
        if (orderData.company && orderData.company.toLowerCase() !== company.toLowerCase()) {
          return;
        }
        setUnreadCount((prev) => prev + 1);
        fetchUnreadCount();
        fetchRecentNotifications();
      });

      // Real-time return requested alert
      socket.on("order:return_requested", (returnData: any) => {
        if (!returnData) return;
        if (returnData.company && returnData.company.toLowerCase() !== company.toLowerCase()) {
          return;
        }
        setUnreadCount((prev) => prev + 1);
        fetchUnreadCount();
        fetchRecentNotifications();
      });
    } catch (err) {
      console.warn("Socket.IO error in NotificationDropdown:", err);
    }

    // Listen to local window events
    const handleLocalOrderUpdate = () => {
      fetchUnreadCount();
      fetchRecentNotifications();
    };

    const handleLocalNotificationRead = (e: any) => {
      setUnreadCount((prev) => Math.max(0, prev - 1));
      const readDetail = e?.detail;
      if (readDetail?.notificationId || readDetail?.orderId) {
        setNotifications((prev) =>
          prev.map((n) => {
            const matchesId = readDetail.notificationId && n.id === readDetail.notificationId;
            const matchesOrder = readDetail.orderId && Number(n.metadata?.order_id) === Number(readDetail.orderId);
            if (matchesId || matchesOrder) {
              return { ...n, is_read: true, read_at: new Date().toISOString() };
            }
            return n;
          })
        );
      }
    };

    window.addEventListener("order:confirmed", handleLocalOrderUpdate);
    window.addEventListener("order:return_requested", handleLocalOrderUpdate);
    window.addEventListener("notification:read", handleLocalNotificationRead);

    return () => {
      if (socket) socket.disconnect();
      window.removeEventListener("order:confirmed", handleLocalOrderUpdate);
      window.removeEventListener("order:return_requested", handleLocalOrderUpdate);
      window.removeEventListener("notification:read", handleLocalNotificationRead);
    };
  }, [user, company]);

  const toggleDropdown = (e: React.MouseEvent) => {
    e.stopPropagation();
    const nextOpen = !isOpen;
    setIsOpen(nextOpen);
    if (nextOpen) {
      fetchRecentNotifications();
      fetchUnreadCount();
    }
  };

  const closeDropdown = () => {
    setIsOpen(false);
  };

  // Mark single notification as read in database and UI
  const markAsRead = async (notificationId: string) => {
    try {
      await fetch(`/api/notifications/${notificationId}/read`, {
        method: "PATCH",
        headers: { "x-tenant": company },
      });

      setUnreadCount((prev) => Math.max(0, prev - 1));
      setNotifications((prev) =>
        prev.map((n) => (n.id === notificationId ? { ...n, is_read: true, read_at: new Date().toISOString() } : n))
      );

      window.dispatchEvent(
        new CustomEvent("notification:read", {
          detail: { notificationId },
        })
      );
    } catch (err) {
      console.error("Failed to mark notification as read:", err);
    }
  };

  // Mark all notifications as read
  const handleMarkAllAsRead = async () => {
    try {
      setMarkingAll(true);
      const res = await fetch("/api/notifications", {
        method: "PATCH",
        headers: { "x-tenant": company },
      });
      const result = await res.json();
      if (result.success) {
        setUnreadCount(0);
        setNotifications((prev) =>
          prev.map((n) => ({ ...n, is_read: true, read_at: new Date().toISOString() }))
        );
      }
    } catch (err) {
      console.error("Failed to mark all as read:", err);
    } finally {
      setMarkingAll(false);
    }
  };

  // Click on the specific order number button
  const handleOrderNoClick = async (n: NotificationDropdownItem) => {
    if (!n.is_read) {
      await markAsRead(n.id);
    }
    closeDropdown();
    const targetOrderId = n.metadata?.order_id;
    if (targetOrderId) {
      router.push(`/${company}/workspace/ecom-orders/${targetOrderId}`);
    } else {
      router.push(`/${company}/workspace/ecom-orders`);
    }
  };

  // Click anywhere else on notification item
  const handleItemClick = async (n: NotificationDropdownItem) => {
    if (!n.is_read) {
      await markAsRead(n.id);
    }
    closeDropdown();

    if (n.type === "order_return_requested" || n.metadata?.return_id) {
      // Return notification navigates directly to that order's detail page
      const targetOrderId = n.metadata?.order_id;
      if (targetOrderId) {
        router.push(`/${company}/workspace/ecom-orders/${targetOrderId}`);
      } else {
        router.push(`/${company}/workspace/ecom-orders`);
      }
    } else if (n.type === "order_confirmed" || n.metadata?.order_id || n.metadata?.order_no) {
      // Confirmed order item body navigates to main orders list
      router.push(`/${company}/workspace/ecom-orders`);
    } else if (n.type === "low_stock") {
      router.push(`/${company}/workspace/inventory`);
    } else {
      router.push(`/${company}/workspace/notifications`);
    }
  };

  const formatRelativeTime = (dateStr: string) => {
    try {
      const diffMs = Date.now() - new Date(dateStr).getTime();
      const diffSec = Math.floor(diffMs / 1000);
      const diffMin = Math.floor(diffSec / 60);
      const diffHrs = Math.floor(diffMin / 60);
      const diffDays = Math.floor(diffHrs / 24);

      if (diffSec < 60) return "Just now";
      if (diffMin < 60) return `${diffMin}m ago`;
      if (diffHrs < 24) return `${diffHrs}h ago`;
      if (diffDays === 1) return "Yesterday";
      return `${diffDays}d ago`;
    } catch {
      return "";
    }
  };

  return (
    <div className="relative">
      {/* Bell Button */}
      <button
        type="button"
        onClick={toggleDropdown}
        className="dropdown-toggle relative flex items-center justify-center text-gray-500 transition-colors bg-white border border-gray-200 rounded-full hover:text-gray-700 h-11 w-11 hover:bg-gray-100 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-white cursor-pointer"
        title="View Notifications"
        aria-expanded={isOpen}
      >
        {unreadCount > 0 && (
          <span className="absolute right-0 top-0.5 z-10 flex h-5 w-5 -translate-y-1 translate-x-1 items-center justify-center rounded-full bg-red-500 text-[10px] font-bold text-white ring-2 ring-white dark:ring-gray-900 animate-pulse">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
        <BellIcon className="w-5 h-5" />
      </button>

      {/* Notification Dropdown Panel */}
      <Dropdown
        isOpen={isOpen}
        onClose={closeDropdown}
        className="w-88 sm:w-96 right-0 overflow-hidden shadow-2xl border border-gray-200 dark:border-gray-800"
      >
        {/* Dropdown Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100 dark:border-gray-800/80 bg-gray-50/70 dark:bg-gray-900/60">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-bold text-gray-900 dark:text-white">Notifications</h3>
            {unreadCount > 0 && (
              <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-blue-100 text-blue-700 dark:bg-blue-900/60 dark:text-blue-300">
                {unreadCount} new
              </span>
            )}
          </div>

          {unreadCount > 0 && (
            <button
              type="button"
              onClick={handleMarkAllAsRead}
              disabled={markingAll}
              className="text-2xs font-semibold text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 transition-colors cursor-pointer disabled:opacity-50"
            >
              {markingAll ? "Marking..." : "Mark all read"}
            </button>
          )}
        </div>

        {/* Dropdown List */}
        <div className="divide-y divide-gray-100 dark:divide-gray-800/60 max-h-[380px] overflow-y-auto">
          {loading && notifications.length === 0 ? (
            <div className="py-10 text-center text-xs text-gray-400">Loading notifications...</div>
          ) : notifications.length === 0 ? (
            <div className="py-12 text-center text-gray-400 space-y-2">
              <EnvelopeOpenIcon className="w-8 h-8 mx-auto text-gray-300 dark:text-gray-600" />
              <p className="text-xs font-semibold">No notifications yet</p>
            </div>
          ) : (
            notifications.map((n) => {
              const isReturn = n.type === "order_return_requested" || Boolean(n.metadata?.return_id);
              const isOrder = !isReturn && (n.type === "order_confirmed" || Boolean(n.metadata?.order_id || n.metadata?.order_no));
              const orderId = n.metadata?.order_id;
              const orderNo = n.metadata?.order_no || (orderId ? `ORD-${orderId}` : "");
              const amount = Number(n.metadata?.total_amount || 0);
              const refundAmount = Number(n.metadata?.refund_amount || 0);
              const customer = n.metadata?.customer_name;
              const reason = n.metadata?.reason;
              const itemCount = n.metadata?.item_count || 1;

              return (
                <div
                  key={n.id}
                  onClick={() => handleItemClick(n)}
                  className={`p-3.5 flex items-start gap-3 transition-colors cursor-pointer group ${
                    !n.is_read
                      ? isReturn
                        ? "bg-rose-50/40 dark:bg-rose-950/20 hover:bg-rose-50/80 dark:hover:bg-rose-950/40"
                        : "bg-blue-50/40 dark:bg-blue-950/20 hover:bg-blue-50/80 dark:hover:bg-blue-950/40"
                      : "hover:bg-gray-50/80 dark:hover:bg-gray-900/40 opacity-85 hover:opacity-100"
                  }`}
                >
                  {/* Icon Badge */}
                  <div className="shrink-0 mt-0.5">
                    {isReturn ? (
                      <div className="w-8 h-8 rounded-xl bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center">
                        <ArrowUturnLeftIcon className="w-4 h-4" />
                      </div>
                    ) : isOrder ? (
                      <div className="w-8 h-8 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                        <ShoppingBagIcon className="w-4 h-4" />
                      </div>
                    ) : (
                      <div className="w-8 h-8 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 flex items-center justify-center">
                        <ExclamationTriangleIcon className="w-4 h-4" />
                      </div>
                    )}
                  </div>

                  {/* Body Text */}
                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex items-center justify-between gap-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className={`text-xs font-bold truncate ${isReturn ? "text-rose-700 dark:text-rose-300" : "text-gray-900 dark:text-gray-100"}`}>
                          {isReturn ? "Return Requested" : isOrder ? "Order Confirmed" : n.title}
                        </span>
                        {!n.is_read && (
                          <span
                            className={`h-1.5 w-1.5 rounded-full shrink-0 ${isReturn ? "bg-rose-600" : "bg-blue-600"}`}
                            title="Unread"
                          />
                        )}
                      </div>
                      <span className="text-[10px] text-gray-400 shrink-0 font-mono">
                        {formatRelativeTime(n.created_at)}
                      </span>
                    </div>

                    {isReturn ? (
                      <div className="text-xs text-gray-600 dark:text-gray-300">
                        <span>Return requested for </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOrderNoClick(n);
                          }}
                          className="font-mono font-bold text-rose-600 dark:text-rose-400 underline underline-offset-2 hover:text-rose-800 dark:hover:text-rose-300 transition-colors cursor-pointer"
                          title="Open specific order details"
                        >
                          {orderNo}
                        </button>
                        <span> ({itemCount} item{itemCount > 1 ? "s" : ""}: {reason || "Reason specified"})</span>

                        <div className="flex items-center justify-between text-2xs text-gray-500 dark:text-gray-400 mt-1 pt-1 border-t border-gray-100 dark:border-gray-800">
                          <span className="truncate max-w-[150px]">
                            {customer ? `Cust: ${customer}` : "Online Storefront"}
                          </span>
                          {refundAmount > 0 && (
                            <span className="font-bold text-rose-600 dark:text-rose-400 font-mono">
                              Est. Rs. {refundAmount.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                            </span>
                          )}
                        </div>
                      </div>
                    ) : isOrder ? (
                      <div className="text-xs text-gray-600 dark:text-gray-300">
                        <span>Order </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOrderNoClick(n);
                          }}
                          className="font-mono font-bold text-indigo-600 dark:text-indigo-400 underline underline-offset-2 hover:text-indigo-800 dark:hover:text-indigo-300 transition-colors cursor-pointer"
                          title="Open specific order details"
                        >
                          {orderNo}
                        </button>
                        <span> has been placed and confirmed.</span>

                        <div className="flex items-center justify-between text-2xs text-gray-500 dark:text-gray-400 mt-1 pt-1 border-t border-gray-100 dark:border-gray-800">
                          <span className="truncate max-w-[150px]">
                            {customer ? `Cust: ${customer}` : "Online Storefront"}
                          </span>
                          {amount > 0 && (
                            <span className="font-bold text-emerald-600 dark:text-emerald-400 font-mono">
                              Rs. {amount.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                            </span>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div className="text-xs text-gray-600 dark:text-gray-300">
                        <p className="line-clamp-2">{n.message}</p>
                        {n.metadata?.sku && (
                          <div className="text-2xs text-gray-400 font-mono mt-1">
                            SKU: {n.metadata.sku} | Qty: {n.metadata.current_qty}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Mark as read checkmark */}
                  {!n.is_read && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        markAsRead(n.id);
                      }}
                      className="shrink-0 p-1 text-gray-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors cursor-pointer rounded-md hover:bg-gray-100 dark:hover:bg-gray-800"
                      title="Mark as read"
                    >
                      <CheckIcon className="w-4 h-4" />
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Dropdown Footer */}
        <div className="p-2.5 border-t border-gray-100 dark:border-gray-800 bg-gray-50/70 dark:bg-gray-900/60 text-center">
          <Link
            href={`/${company}/workspace/notifications`}
            onClick={closeDropdown}
            className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 transition-colors"
          >
            <span>View all in Inbox</span>
            <ChevronRightIcon className="w-3.5 h-3.5" />
          </Link>
        </div>
      </Dropdown>
    </div>
  );
}
