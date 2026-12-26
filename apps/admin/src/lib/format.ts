import type { OrderStatus, PriceRange } from "./types";

const money = new Map<string, Intl.NumberFormat>();

/** Integer cents → "$1,234.50". Money is integer cents everywhere else. */
export function formatMoney(cents: number, currency = "USD"): string {
  let f = money.get(currency);
  if (!f) {
    f = new Intl.NumberFormat("en-US", { style: "currency", currency });
    money.set(currency, f);
  }
  return f.format(cents / 100);
}

export function formatPriceRange(range: PriceRange | null, currency = "USD"): string {
  if (!range) return "—";
  return range.minCents === range.maxCents
    ? formatMoney(range.minCents, currency)
    : `${formatMoney(range.minCents, currency)} – ${formatMoney(range.maxCents, currency)}`;
}

const integer = new Intl.NumberFormat("en-US");
export function formatNumber(n: number): string {
  return integer.format(n);
}

/** "Jun 15, 2026, 8:00 AM" in the viewer's time zone. */
export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { dateStyle: "medium" });
}

/** Signed stock change: "+12", "−3". */
export function formatDelta(delta: number): string {
  return delta > 0 ? `+${integer.format(delta)}` : `−${integer.format(Math.abs(delta))}`;
}

/**
 * Dollars typed by an admin → integer cents. Accepts "12", "12.5", "12.50",
 * "1,299.00" and a leading "$". Returns null for anything else (negative,
 * more than two decimals, letters), so the form can show an error instead of
 * guessing. String arithmetic, never floating point.
 */
export function parseDollars(input: string): number | null {
  const s = input.trim().replace(/^\$/, "").replace(/,/g, "");
  const m = /^(\d{1,7})(?:\.(\d{0,2}))?$/.exec(s);
  if (!m) return null;
  const whole = Number(m[1]);
  const frac = Number((m[2] ?? "").padEnd(2, "0"));
  return whole * 100 + frac;
}

/** Integer cents → "12.50" for an input field. */
export function centsToInput(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return "";
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

const STATUS_LABELS: Record<OrderStatus, string> = {
  PENDING_PAYMENT: "Awaiting payment",
  CAPTURING: "Capturing payment",
  PAID: "Paid",
  FULFILLED: "Shipped",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
  EXPIRED: "Expired",
  REFUNDED: "Refunded",
};

export function statusLabel(status: OrderStatus): string {
  return STATUS_LABELS[status] ?? status;
}

/** Visual tone of a status pill. The label text always carries the meaning; the tone only supports it. */
export type Tone = "neutral" | "info" | "good" | "warning" | "critical";
const STATUS_TONES: Record<OrderStatus, Tone> = {
  PENDING_PAYMENT: "warning",
  CAPTURING: "info",
  PAID: "info",
  FULFILLED: "info",
  DELIVERED: "good",
  CANCELLED: "neutral",
  EXPIRED: "neutral",
  REFUNDED: "critical",
};
export function statusTone(status: OrderStatus): Tone {
  return STATUS_TONES[status] ?? "neutral";
}

/** "Color: Black / Size: M" from a variant's options; "Default" when it has none. */
export function variantLabel(options: Record<string, string>): string {
  const parts = Object.entries(options).map(([k, v]) => `${k}: ${v}`);
  return parts.length ? parts.join(" / ") : "Default";
}

/** The API's canonical option signature "color=black|size=m" → "color: black / size: m". */
export function signatureLabel(signature: string): string {
  if (!signature) return "";
  return signature
    .split("|")
    .map((pair) => {
      const i = pair.indexOf("=");
      return i < 0 ? pair : `${pair.slice(0, i)}: ${pair.slice(i + 1)}`;
    })
    .join(" / ");
}
