import { z } from "zod";
import { ADMIN_ADJUSTMENT_REASONS } from "./inventory.types.js";

/** Same ceiling as the catalog's initialStock; keeps far away from the INT column limit. */
export const MAX_STOCK = 1_000_000;

const id = z.uuid({ error: "Must be a valid ID." });

/** Query strings arrive as text; an empty value means "not given". */
const queryInt = (min: number, max: number) =>
  z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(min).max(max).optional());

const variantParams = z.object({ id });

export const variantIdSchema = { params: variantParams };

export const adjustStockSchema = {
  params: variantParams,
  body: z
    .strictObject({
      /** Change to on-hand stock: positive adds, negative removes. Never zero. */
      delta: z
        .number()
        .int()
        .min(-MAX_STOCK)
        .max(MAX_STOCK)
        .refine((d) => d !== 0, { error: "delta must not be 0." }),
      reason: z.enum(ADMIN_ADJUSTMENT_REASONS),
      note: z.string().trim().min(1).max(500).optional(),
      /**
       * The on-hand value the admin saw. When sent, the change is refused with
       * 409 STOCK_CHANGED if the stock moved meanwhile; this also makes a
       * double-submitted form harmless. Recommended for every UI call.
       */
      expectedStockOnHand: z.number().int().min(0).max(MAX_STOCK).optional(),
    })
    .refine((b) => b.reason !== "RESTOCK" || b.delta > 0, {
      error: "A RESTOCK must add stock (delta > 0); use ADJUSTMENT to remove stock.",
      path: ["delta"],
    })
    .refine((b) => b.reason !== "ADJUSTMENT" || b.note !== undefined, {
      error: "An ADJUSTMENT needs a note explaining why (e.g. damaged, stock count).",
      path: ["note"],
    }),
};
export type AdjustStockInput = z.output<typeof adjustStockSchema.body>;

const pageQuery = (defaultLimit: number) =>
  z.object({
    page: queryInt(1, 1000).transform((v) => v ?? 1),
    limit: queryInt(1, 100).transform((v) => v ?? defaultLimit),
  });

export const listMovementsSchema = { params: variantParams, query: pageQuery(50) };
export const lowStockSchema = { query: pageQuery(50) };
export type PageQuery = z.output<ReturnType<typeof pageQuery>>;
