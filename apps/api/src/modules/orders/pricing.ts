import type { Totals } from "./orders.types.js";

export type PricingConfig = {
  /** Flat shipping fee per order (assumption A13). */
  shippingFlatCents: number;
  /** Tax rate in basis points of the subtotal (825 = 8.25 %). */
  taxRateBps: number;
};

/**
 * All money is integer cents. Tax is rounded half up with integer arithmetic
 * (no floating point): floor((subtotal × bps + 5000) / 10000).
 */
export function computeTotals(subtotalCents: number, config: PricingConfig): Totals {
  const shippingCents = config.shippingFlatCents;
  const taxCents = Math.floor((subtotalCents * config.taxRateBps + 5_000) / 10_000);
  return { subtotalCents, shippingCents, taxCents, totalCents: subtotalCents + shippingCents + taxCents };
}
