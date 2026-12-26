"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { CheckIcon } from "@/components/icons";
import { useAuth } from "@/components/providers";
import { api, ApiError } from "@/lib/api-client";
import { formatDateTime, formatPrice, orderStatusLabel } from "@/lib/format";
import type { Order } from "@/lib/types";

/**
 * Shown to the customer who owns the order (access token) or to the guest whose
 * browser holds this order's access cookie. Anyone else gets the same 404 as
 * for an order that does not exist, so order numbers cannot be probed.
 */
export function OrderView({ orderNumber }: { orderNumber: string }) {
  const { session } = useAuth();
  const [order, setOrder] = useState<Order | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  const load = useCallback(async () => {
    try {
      setOrder((await api<{ order: Order }>(`/orders/${orderNumber}`)).data.order);
      setError(null);
    } catch (e) {
      setError(
        e instanceof ApiError && e.status === 404
          ? "We could not find this order in this browser. Sign in to the account that placed it, or use order tracking."
          : e instanceof ApiError
            ? e.message
            : "Could not load the order.",
      );
    }
  }, [orderNumber]);

  useEffect(() => {
    if (session.status !== "loading") void load();
  }, [session.status, load]);

  async function cancel() {
    if (!window.confirm("Cancel this order? The items will be released.")) return;
    setCancelling(true);
    try {
      setOrder((await api<{ order: Order }>(`/orders/${orderNumber}/cancel`, { method: "POST" })).data.order);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not cancel the order.");
    } finally {
      setCancelling(false);
    }
  }

  if (error && !order) {
    return (
      <>
        <h1 className="display-sm">Order {orderNumber}</h1>
        <p className="notice notice-error">{error}</p>
        <p>
          <Link href="/orders/lookup">Track an order</Link> · <Link href={`/login?next=/orders/${orderNumber}`}>Sign in</Link>
        </p>
      </>
    );
  }
  if (!order) return <div className="skeleton-block" aria-label="Loading your order" />;

  const a = order.shippingAddress;
  return (
    <>
      <header className="order-hero">
        {order.status !== "CANCELLED" && order.status !== "EXPIRED" && (
          <span className="order-hero-icon">
            <CheckIcon width={28} height={28} />
          </span>
        )}
        <p className="eyebrow">Order {order.orderNumber}</p>
        <h1 className="display-sm">
          {order.status === "CANCELLED" ? "This order was cancelled" : order.status === "EXPIRED" ? "This order has expired" : "Thank you for your order"}
        </h1>
        <p className={`status status-${order.status.toLowerCase()}`}>{orderStatusLabel(order.status)}</p>
      </header>
      {error && <p className="notice notice-error">{error}</p>}

      {order.status === "PENDING_PAYMENT" && (
        <div className="panel panel-highlight">
          <p>
            <strong>Your items are reserved</strong>
            {order.reservationExpiresAt && <> until {formatDateTime(order.reservationExpiresAt)}</>}.
          </p>
          <p>Online payment is not available yet, so this order cannot be paid here. You can cancel it at any time before payment.</p>
          <button suppressHydrationWarning type="button" className="button button-ghost" disabled={cancelling} onClick={cancel}>
            {cancelling ? "Cancelling…" : "Cancel order"}
          </button>
        </div>
      )}
      {order.isGuest && (
        <p className="muted small">
          Keep your order number. This browser can open this page for 30 days; from anywhere else, use <Link href="/orders/lookup">order tracking</Link> with your email.
        </p>
      )}

      <div className="order-grid">
        <section aria-labelledby="items-h" className="panel">
          <h2 id="items-h">Items</h2>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Item</th>
                <th scope="col">Qty</th>
                <th scope="col">Price</th>
                <th scope="col">Total</th>
              </tr>
            </thead>
            <tbody>
              {order.items.map((i) => (
                <tr key={i.variantId}>
                  <td>
                    {i.productName}
                    {i.variantLabel && <span className="muted"> ({i.variantLabel})</span>}
                  </td>
                  <td>{i.quantity}</td>
                  <td>{formatPrice(i.unitPriceCents, order.currency)}</td>
                  <td>{formatPrice(i.lineTotalCents, order.currency)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <Row label="Subtotal" cents={order.subtotalCents} currency={order.currency} />
              <Row label="Shipping" cents={order.shippingCents} currency={order.currency} />
              <Row label="Tax" cents={order.taxCents} currency={order.currency} />
              <Row label="Total" cents={order.totalCents} currency={order.currency} strong />
            </tfoot>
          </table>
        </section>
        <section aria-labelledby="ship-h" className="panel">
          <h2 id="ship-h">Shipping to</h2>
          <address>
            {a.name}
            <br />
            {a.line1}
            {a.line2 && (
              <>
                <br />
                {a.line2}
              </>
            )}
            <br />
            {a.city}
            {a.region ? `, ${a.region}` : ""} {a.postalCode}
            <br />
            {a.country}
          </address>
          <p className="muted">Confirmation email: {order.email}</p>
          <h2>History</h2>
          <ol className="timeline">
            {order.timeline.map((t, i) => (
              <li key={i}>
                {orderStatusLabel(t.status)} <span className="muted">— {formatDateTime(t.at)}</span>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </>
  );
}

function Row({ label, cents, currency, strong }: { label: string; cents: number; currency: string; strong?: boolean }) {
  return (
    <tr>
      <th scope="row" colSpan={3}>
        {label}
      </th>
      <td>{strong ? <strong>{formatPrice(cents, currency)}</strong> : formatPrice(cents, currency)}</td>
    </tr>
  );
}
