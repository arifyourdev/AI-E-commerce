import type { OrderStatus, PriceRange } from "./types";

const formatters = new Map<string, Intl.NumberFormat>();

/** Integer cents → "$19.99". Money is never handled as floating-point dollars anywhere else. */
export function formatPrice(cents: number, currency = "USD"): string {
  let f = formatters.get(currency);
  if (!f) {
    f = new Intl.NumberFormat("en-US", { style: "currency", currency });
    formatters.set(currency, f);
  }
  return f.format(cents / 100);
}

/** "$19.99" or "$19.99 – $21.99". */
export function formatPriceRange(range: PriceRange, currency = "USD"): string {
  return range.minCents === range.maxCents
    ? formatPrice(range.minCents, currency)
    : `${formatPrice(range.minCents, currency)} – ${formatPrice(range.maxCents, currency)}`;
}

/** Cents as a plain decimal string for structured data ("19.99"). */
export function centsToDecimal(cents: number): string {
  return (cents / 100).toFixed(2);
}

const STATUS_LABELS: Record<OrderStatus, string> = {
  PENDING_PAYMENT: "Awaiting payment",
  CAPTURING: "Processing payment",
  PAID: "Paid",
  FULFILLED: "Shipped",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
  EXPIRED: "Expired (not paid in time)",
  REFUNDED: "Refunded",
};

export function orderStatusLabel(status: OrderStatus): string {
  return STATUS_LABELS[status] ?? status;
}

export function formatDateTime(iso: string): string {
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
}
