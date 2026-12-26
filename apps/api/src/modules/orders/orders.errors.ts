import { ConflictError, UnprocessableError } from "../../common/errors/index.js";
import type { OrderStatus } from "./order-state.js";

/** 409 (ORD-2): the order is not in a state that allows this change. */
export class InvalidStateTransitionError extends ConflictError {
  constructor(from: OrderStatus, to: OrderStatus) {
    super("INVALID_STATE_TRANSITION", `An order that is ${from} cannot become ${to}.`, { from, to });
  }
}

export class CartEmptyError extends UnprocessableError {
  constructor() {
    super("CART_EMPTY", "Your cart is empty.");
  }
}

/** 409: the total the buyer saw is not the total now (a price changed since). Nothing was reserved. */
export class PriceChangedError extends ConflictError {
  constructor(expectedTotalCents: number, totalCents: number) {
    super("PRICE_CHANGED", "Prices changed since you last viewed your cart. Please review the new total.", {
      expectedTotalCents,
      totalCents,
    });
  }
}

/** 409 (PAY-5): an order flagged for review is not fulfilled until an admin clears it. */
export class OrderNeedsReviewError extends ConflictError {
  constructor(reason: string | null) {
    super("ORDER_NEEDS_REVIEW", "This order is flagged for review and cannot be fulfilled yet.", { reason });
  }
}
