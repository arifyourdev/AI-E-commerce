import { UnprocessableError } from "../../common/errors/index.js";

/** 422: the variant exists but is not for sale (inactive, or its product is hidden or deleted). */
export class VariantUnavailableError extends UnprocessableError {
  constructor(variantId: string) {
    super("VARIANT_UNAVAILABLE", "This item is no longer for sale.", { variantId });
  }
}

/** 422: the cart already holds the maximum number of different items. */
export class CartFullError extends UnprocessableError {
  constructor(maxLines: number) {
    super("CART_FULL", `A cart can hold at most ${maxLines} different items.`, { maxLines });
  }
}
