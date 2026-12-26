"use client";

import Link from "next/link";
import { useState } from "react";
import { BagIcon, LockIcon, MinusIcon, PlusIcon } from "@/components/icons";
import { useCart } from "@/components/providers";
import { ApiError } from "@/lib/api-client";
import { formatPrice } from "@/lib/format";
import type { CartLine } from "@/lib/types";

const MAX_QUANTITY = 99;

export function CartView() {
  const { cart, warnings, loading, error, update, remove } = useCart();
  const [busy, setBusy] = useState<string | null>(null);
  const [lineError, setLineError] = useState<string | null>(null);

  async function run(variantId: string, action: () => Promise<void>) {
    setBusy(variantId);
    setLineError(null);
    try {
      await action();
    } catch (e) {
      setLineError(e instanceof ApiError ? e.message : "Could not update your bag.");
    } finally {
      setBusy(null);
    }
  }

  if (loading && !cart) return <div className="skeleton-block" aria-label="Loading your bag" />;
  if (error && !cart) return <p className="notice notice-error">{error}</p>;
  if (!cart || cart.items.length === 0) {
    return (
      <div className="empty-panel">
        <span className="empty-icon">
          <BagIcon width={28} height={28} />
        </span>
        <p className="empty-title">Your bag is empty</p>
        <p className="muted">Find something you will use every day.</p>
        <Link href="/products" className="button button-primary">
          Start shopping
        </Link>
      </div>
    );
  }

  return (
    <div className="cart">
      <div>
        {warnings.length > 0 && (
          <ul className="notice notice-warn" role="status">
            {warnings.map((w, i) => (
              <li key={i}>{w.message}</li>
            ))}
          </ul>
        )}
        {lineError && <p className="notice notice-error">{lineError}</p>}
        <ul className="cart-lines">
          {cart.items.map((line) => (
            <Line
              key={line.variantId}
              line={line}
              busy={busy === line.variantId}
              onQuantity={(q) => run(line.variantId, () => update(line.variantId, q))}
              onRemove={() => run(line.variantId, () => remove(line.variantId))}
            />
          ))}
        </ul>
        <Link href="/products" className="text-link">
          ← Continue shopping
        </Link>
      </div>
      <aside className="summary-card" aria-label="Order summary">
        <h2 className="summary-title">Summary</h2>
        <dl className="summary-rows">
          <div>
            <dt>
              Subtotal · {cart.itemCount} {cart.itemCount === 1 ? "item" : "items"}
            </dt>
            <dd>{formatPrice(cart.subtotalCents, cart.currency)}</dd>
          </div>
          <div>
            <dt>Shipping &amp; tax</dt>
            <dd className="muted">At checkout</dd>
          </div>
        </dl>
        {cart.canCheckout ? (
          <Link href="/checkout" className="button button-primary button-lg button-block">
            <LockIcon width={18} height={18} /> Secure checkout
          </Link>
        ) : (
          <p className="notice notice-warn">Some items need your attention before you can check out.</p>
        )}
        <p className="muted small center">Guest checkout available. No account needed.</p>
      </aside>
    </div>
  );
}

function Line({ line, busy, onQuantity, onRemove }: { line: CartLine; busy: boolean; onQuantity(q: number): void; onRemove(): void }) {
  const disabled = busy || line.status === "UNAVAILABLE";
  return (
    <li className={`cart-line${busy ? " is-busy" : ""}`}>
      <Link href={`/products/${line.productSlug}`} className="cart-thumb" tabIndex={-1} aria-hidden="true">
        {line.image ? <img src={line.image.url} alt="" width={120} height={150} loading="lazy" /> : <div className="image-missing" />}
      </Link>
      <div className="cart-line-info">
        <Link href={`/products/${line.productSlug}`} className="cart-line-name">
          {line.productName}
        </Link>
        {line.options.length > 0 && <p className="muted small">{line.options.map((o) => `${o.name}: ${o.value}`).join(" · ")}</p>}
        <p className="small">{formatPrice(line.unitPriceCents)} each</p>
        {line.status === "INSUFFICIENT_STOCK" && <p className="notice notice-warn small">Only {line.availableQuantity ?? 0} left. Lower the quantity to continue.</p>}
        {line.status === "UNAVAILABLE" && <p className="notice notice-error small">No longer for sale. Remove it to continue.</p>}
        <div className="cart-line-controls">
          <div className="stepper stepper-sm" role="group" aria-label={`Quantity for ${line.productName}`}>
            <button suppressHydrationWarning type="button" aria-label="Decrease quantity" disabled={disabled || line.quantity <= 1} onClick={() => onQuantity(line.quantity - 1)}>
              <MinusIcon width={14} height={14} />
            </button>
            <output aria-live="polite">{line.quantity}</output>
            <button suppressHydrationWarning type="button" aria-label="Increase quantity" disabled={disabled || line.quantity >= MAX_QUANTITY} onClick={() => onQuantity(line.quantity + 1)}>
              <PlusIcon width={14} height={14} />
            </button>
          </div>
          <button suppressHydrationWarning type="button" className="link-button small" disabled={busy} onClick={onRemove}>
            Remove
          </button>
        </div>
      </div>
      <strong className="cart-line-total">{formatPrice(line.lineTotalCents)}</strong>
    </li>
  );
}
