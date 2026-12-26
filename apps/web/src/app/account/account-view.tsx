"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useAuth } from "@/components/providers";
import { api, ApiError } from "@/lib/api-client";
import { formatDateTime, formatPrice, orderStatusLabel } from "@/lib/format";
import type { OrderSummary } from "@/lib/types";

type OrderList = { items: OrderSummary[]; page: number; limit: number; hasMore: boolean };

export function AccountView() {
  const router = useRouter();
  const { session, logout } = useAuth();
  const [orders, setOrders] = useState<OrderList | null>(null);
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (session.status === "anonymous") router.replace("/login?next=/account");
  }, [session.status, router]);

  const userId = session.status === "signed-in" ? session.user.id : null;
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    api<OrderList>(`/orders?page=${page}&limit=20`)
      .then(({ data }) => !cancelled && setOrders(data))
      .catch((e) => !cancelled && setError(e instanceof ApiError ? e.message : "Could not load your orders."));
    return () => {
      cancelled = true;
    };
  }, [userId, page]);

  if (session.status !== "signed-in") return <div className="skeleton-block" aria-label="Loading" />;

  return (
    <>
      <p>
        Signed in as <strong>{session.user.name}</strong> ({session.user.email}){" "}
        <button suppressHydrationWarning
          type="button"
          className="link-button"
          onClick={async () => {
            await logout();
            router.push("/");
          }}
        >
          Sign out
        </button>
      </p>
      <h2 className="section-title">Your orders</h2>
      {error && <p className="notice notice-error">{error}</p>}
      {!orders ? (
        <p className="muted">Loading orders…</p>
      ) : orders.items.length === 0 ? (
        <p className="empty-panel">
          No orders yet. <Link href="/products">Start shopping</Link>
        </p>
      ) : (
        <>
          <div className="panel"><table className="table">
            <thead>
              <tr>
                <th scope="col">Order</th>
                <th scope="col">Placed</th>
                <th scope="col">Items</th>
                <th scope="col">Total</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {orders.items.map((o) => (
                <tr key={o.orderNumber}>
                  <td>
                    <Link href={`/orders/${o.orderNumber}`}>{o.orderNumber}</Link>
                  </td>
                  <td>{formatDateTime(o.createdAt)}</td>
                  <td>{o.itemCount}</td>
                  <td>{formatPrice(o.totalCents, o.currency)}</td>
                  <td>
                    <span className={`status status-${o.status.toLowerCase()}`}>{orderStatusLabel(o.status)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div>
          <nav className="pagination" aria-label="Order pages">
            <button suppressHydrationWarning type="button" className="link-button" disabled={page === 1} onClick={() => setPage((p) => p - 1)}>
              ← Newer
            </button>
            <span>Page {page}</span>
            <button suppressHydrationWarning type="button" className="link-button" disabled={!orders.hasMore} onClick={() => setPage((p) => p + 1)}>
              Older →
            </button>
          </nav>
        </>
      )}
    </>
  );
}
