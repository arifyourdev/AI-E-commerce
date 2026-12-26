import { z } from "zod";
import { ORDER_NUMBER_PATTERN, ORDER_STATUSES } from "./order-state.js";

const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v ? v : null));

const email = z.string().trim().toLowerCase().max(254).pipe(z.email({ error: "Must be a valid email address." }));

export const orderNumber = z
  .string()
  .trim()
  .toUpperCase()
  .regex(ORDER_NUMBER_PATTERN, "Must be an order number like ORD-7KQ29XHM.");

const queryInt = (min: number, max: number) =>
  z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(min).max(max).optional());

export const checkoutSchema = {
  body: z.strictObject({
    /** Required for guests. Customers always use their account email (ORD-1). */
    email: email.optional(),
    shippingAddress: z.strictObject({
      name: text(100),
      line1: text(200),
      line2: optionalText(200),
      city: text(100),
      region: optionalText(100),
      postalCode: text(20).regex(/^[A-Za-z0-9][A-Za-z0-9 -]*$/, "Use letters, digits, spaces and dashes."),
      country: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z]{2}$/, "Use a 2-letter country code, e.g. US."),
    }),
    phone: z
      .string()
      .trim()
      .regex(/^\+?[0-9 ()-]{5,30}$/, "Use digits, spaces, ( ) - and an optional leading +.")
      .optional()
      .transform((v) => v ?? null),
    /**
     * Optional, recommended: the total the buyer was shown. If prices changed
     * meanwhile, checkout stops with 409 PRICE_CHANGED instead of charging a
     * different amount.
     */
    expectedTotalCents: z.number().int().min(0).optional(),
  }),
};
export type CheckoutInput = z.output<typeof checkoutSchema.body>;

export const orderNumberParams = { params: z.object({ orderNumber }) };

export const listMyOrdersSchema = {
  query: z.object({
    page: queryInt(1, 1000).transform((v) => v ?? 1),
    limit: queryInt(1, 50).transform((v) => v ?? 20),
  }),
};

export const lookupSchema = { body: z.strictObject({ orderNumber, email }) };

export const adminListOrdersSchema = {
  query: z.object({
    status: z.enum(ORDER_STATUSES).optional(),
    needsReview: z
      .enum(["true", "false"])
      .optional()
      .transform((v) => (v === undefined ? undefined : v === "true")),
    email: email.optional(),
    page: queryInt(1, 1000).transform((v) => v ?? 1),
    limit: queryInt(1, 100).transform((v) => v ?? 50),
  }),
};
export type AdminListOrdersQuery = z.output<typeof adminListOrdersSchema.query>;

/** ORD-4: what an admin may set by hand. PAID and REFUNDED come only from payments; EXPIRED only from the job. */
export const ADMIN_TARGET_STATUSES = ["FULFILLED", "DELIVERED", "CANCELLED"] as const;

export const adminUpdateStatusSchema = {
  params: z.object({ orderNumber }),
  body: z.strictObject({
    status: z.enum(ADMIN_TARGET_STATUSES),
    note: z.string().trim().min(1).max(500).optional(),
  }),
};
