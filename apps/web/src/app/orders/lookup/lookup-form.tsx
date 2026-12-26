"use client";

import { useState, type FormEvent } from "react";
import { api, ApiError } from "@/lib/api-client";
import { formatDateTime, orderStatusLabel } from "@/lib/format";
import type { OrderStatus } from "@/lib/types";

type Result = { orderNumber: string; status: OrderStatus; createdAt: string; updatedAt: string };

/** Status only: the API never returns the address or items to a lookup (docs/09 ORD-7). */
export function LookupForm() {
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const { data } = await api<{ order: Result }>("/orders/lookup", {
        method: "POST",
        body: { orderNumber: String(f.get("orderNumber") ?? "").trim(), email: String(f.get("email") ?? "").trim() },
      });
      setResult(data.order);
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 404
          ? "No order matches that number and email."
          : err instanceof ApiError
            ? err.message
            : "Something went wrong. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <form onSubmit={onSubmit} className="form narrow">
        <div className="field">
          <label htmlFor="orderNumber">Order number</label>
          <input suppressHydrationWarning id="orderNumber" name="orderNumber" required placeholder="ORD-XXXXXXXX" maxLength={20} autoComplete="off" />
        </div>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input suppressHydrationWarning id="email" name="email" type="email" required maxLength={254} autoComplete="email" />
        </div>
        <button suppressHydrationWarning type="submit" className="button button-primary" disabled={busy}>
          {busy ? "Checking…" : "Check status"}
        </button>
      </form>
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      {result && (
        <div className="notice notice-ok" role="status">
          <p>
            Order <strong>{result.orderNumber}</strong>: {orderStatusLabel(result.status)}
          </p>
          <p className="muted small">
            Placed {formatDateTime(result.createdAt)} · last update {formatDateTime(result.updatedAt)}
          </p>
        </div>
      )}
    </>
  );
}
