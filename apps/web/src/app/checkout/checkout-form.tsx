"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { LockIcon } from "@/components/icons";
import { useAuth, useCart } from "@/components/providers";
import { api, ApiError, newIdempotencyKey } from "@/lib/api-client";
import { formatPrice } from "@/lib/format";
import type { Order } from "@/lib/types";

const FIELDS = [
  { name: "name", label: "Full name", autoComplete: "name", required: true, max: 100 },
  { name: "line1", label: "Street address", autoComplete: "address-line1", required: true, max: 200 },
  { name: "line2", label: "Apartment, suite (optional)", autoComplete: "address-line2", required: false, max: 200 },
  { name: "city", label: "City", autoComplete: "address-level2", required: true, max: 100 },
  { name: "region", label: "State / region (optional)", autoComplete: "address-level1", required: false, max: 100 },
  { name: "postalCode", label: "Postal code", autoComplete: "postal-code", required: true, max: 20 },
  { name: "country", label: "Country code (e.g. US)", autoComplete: "country", required: true, max: 2 },
] as const;

export function CheckoutForm() {
  const router = useRouter();
  const { session } = useAuth();
  const { cart, loading, reload } = useCart();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  /**
   * One Idempotency-Key per checkout attempt. If the response is lost (network
   * error) the buyer presses the button again with the SAME key and gets the same
   * order back instead of a second one. The API frees the key when a request
   * fails, so fixing the form and resubmitting with it is safe too.
   */
  const keyRef = useRef<string | null>(null);

  if (session.status === "loading" || (loading && !cart)) return <p className="muted">Loading…</p>;
  if (!cart || cart.items.length === 0) {
    return (
      <p className="empty">
        Your cart is empty. <Link href="/products">Continue shopping</Link>
      </p>
    );
  }
  if (!cart.canCheckout) {
    return (
      <p className="notice notice-warn">
        Some items in your cart need attention. <Link href="/cart">Review your cart</Link>
      </p>
    );
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => String(f.get(k) ?? "").trim();
    const optional = (k: string) => text(k) || undefined;
    const body = {
      ...(session.status === "signed-in" ? {} : { email: text("email") }),
      shippingAddress: {
        name: text("name"),
        line1: text("line1"),
        line2: optional("line2"),
        city: text("city"),
        region: optional("region"),
        postalCode: text("postalCode"),
        country: text("country").toUpperCase(),
      },
      phone: optional("phone"),
    };
    keyRef.current ??= newIdempotencyKey();
    setSubmitting(true);
    setErrors({});
    setFormError(null);
    try {
      const { data } = await api<{ order: Order }>("/checkout", { method: "POST", body, headers: { "Idempotency-Key": keyRef.current } });
      keyRef.current = null;
      await reload(); // the cart is now empty
      router.push(`/orders/${data.order.orderNumber}`);
    } catch (err) {
      if (err instanceof ApiError) {
        // A definite answer from the server (not a lost response): the next attempt gets a new key.
        if (err.status !== 0 && err.code !== "REQUEST_IN_PROGRESS") keyRef.current = null;
        const fields = err.fieldErrors();
        setErrors(fields);
        setFormError(Object.keys(fields).length ? "Please check the highlighted fields." : err.message);
        if (err.code === "INSUFFICIENT_STOCK" || err.code === "CART_EMPTY") await reload();
      } else {
        setFormError("Something went wrong. Please try again.");
      }
      setSubmitting(false);
    }
  }

  const fieldError = (name: string) => errors[name] ?? errors[`shippingAddress.${name}`];

  return (
    <div className="checkout">
      <form onSubmit={onSubmit} className="checkout-form">
        <section className="panel">
          <h2 className="panel-title">
            <span className="step">1</span> Contact
          </h2>
          {session.status === "signed-in" ? (
            <p className="muted">
              Ordering as <strong>{session.user.email}</strong>. Your confirmation and order history live in your account.
            </p>
          ) : (
            <>
              <Field name="email" label="Email for your order confirmation" type="email" autoComplete="email" required max={254} error={fieldError("email")} />
              <p className="muted small">
                Checking out as a guest. <Link href="/login?next=/checkout">Sign in</Link> to save this order to your account.
              </p>
            </>
          )}
        </section>

        <section className="panel">
          <h2 className="panel-title">
            <span className="step">2</span> Shipping address
          </h2>
          <div className="field-grid">
            {FIELDS.map((fd) => (
              <Field
                key={fd.name}
                name={fd.name}
                label={fd.label}
                autoComplete={fd.autoComplete}
                required={fd.required}
                max={fd.max}
                error={fieldError(fd.name)}
                half={fd.name === "city" || fd.name === "region" || fd.name === "postalCode" || fd.name === "country"}
              />
            ))}
            <Field name="phone" label="Phone (optional, for delivery questions)" type="tel" autoComplete="tel" required={false} max={30} error={fieldError("phone")} />
          </div>
        </section>

        {formError && (
          <p className="notice notice-error" role="alert">
            {formError}
          </p>
        )}
        <button suppressHydrationWarning type="submit" className="button button-primary button-lg button-block" disabled={submitting}>
          <LockIcon width={18} height={18} /> {submitting ? "Placing your order…" : "Place order"}
        </button>
        <p className="muted small center">Your items are held for 15 minutes after you place the order. Nothing is charged yet.</p>
      </form>

      <aside className="summary-card" aria-label="Order summary">
        <h2 className="summary-title">In your bag</h2>
        <ul className="summary-items">
          {cart.items.map((l) => (
            <li key={l.variantId}>
              <span className="summary-thumb">
                {l.image ? <img src={l.image.url} alt="" width={64} height={80} loading="lazy" /> : <span className="image-missing" />}
                <span className="summary-qty">{l.quantity}</span>
              </span>
              <span className="summary-name">
                {l.productName}
                {l.options.length > 0 && <span className="muted small">{l.options.map((o) => o.value).join(" / ")}</span>}
              </span>
              <span>{formatPrice(l.lineTotalCents)}</span>
            </li>
          ))}
        </ul>
        <dl className="summary-rows">
          <div>
            <dt>Subtotal</dt>
            <dd>{formatPrice(cart.subtotalCents, cart.currency)}</dd>
          </div>
          <div>
            <dt>Shipping &amp; tax</dt>
            <dd className="muted">Calculated next</dd>
          </div>
        </dl>
        <p className="muted small">The exact total is shown on your order page before payment.</p>
      </aside>
    </div>
  );
}

function Field(props: { name: string; label: string; type?: string; autoComplete: string; required: boolean; max: number; error: string | undefined; half?: boolean }) {
  const id = `f-${props.name}`;
  return (
    <div className={props.half ? "field field-half" : "field"}>
      <label htmlFor={id}>{props.label}</label>
      <input suppressHydrationWarning
        id={id}
        name={props.name}
        type={props.type ?? "text"}
        autoComplete={props.autoComplete}
        required={props.required}
        maxLength={props.max}
        aria-invalid={props.error ? true : undefined}
        aria-describedby={props.error ? `${id}-err` : undefined}
      />
      {props.error && (
        <p id={`${id}-err`} className="field-error">
          {props.error}
        </p>
      )}
    </div>
  );
}
