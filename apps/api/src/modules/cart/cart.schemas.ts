import { z } from "zod";

/** Per line; matches the cart_items_quantity_check constraint (1..99). */
export const MAX_QUANTITY_PER_LINE = 99;
/** Different variants per cart; bounds the work of every view and checkout. */
export const MAX_CART_LINES = 50;

const variantId = z.uuid({ error: "Must be a valid ID." }).transform((v) => v.toLowerCase());
const quantity = z.number().int().min(1).max(MAX_QUANTITY_PER_LINE);

export const addItemSchema = {
  body: z.strictObject({ variantId, quantity: quantity.default(1) }),
};
export type AddItemInput = z.output<typeof addItemSchema.body>;

export const updateItemSchema = {
  params: z.object({ variantId }),
  body: z.strictObject({ quantity }),
};

export const removeItemSchema = { params: z.object({ variantId }) };
