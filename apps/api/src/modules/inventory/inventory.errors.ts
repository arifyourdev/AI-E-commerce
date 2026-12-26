import { ConflictError, UnprocessableError } from "../../common/errors/index.js";

export type StockShortage = {
  variantId: string;
  requested: number;
  /** What can be reserved right now; 0 when the variant is unknown, inactive or its product is not for sale. */
  available: number;
};

/** 409 INSUFFICIENT_STOCK: one entry per variant that could not be reserved (INV-3). */
export class InsufficientStockError extends ConflictError {
  constructor(readonly shortages: StockShortage[]) {
    super("INSUFFICIENT_STOCK", "Some items are no longer available in the requested quantity.", { items: shortages });
  }
}

/** 409: the admin's view of the stock is out of date (optimistic concurrency on adjustments). */
export class StockChangedError extends ConflictError {
  constructor(currentStockOnHand: number) {
    super("STOCK_CHANGED", "The stock changed since you last loaded it. Reload and try again.", { currentStockOnHand });
  }
}

/** 422: on-hand stock may not drop below what unpaid orders already hold. */
export class StockBelowReservedError extends UnprocessableError {
  constructor(stockOnHand: number, stockReserved: number) {
    super(
      "STOCK_BELOW_RESERVED",
      `On-hand stock cannot go below the ${stockReserved} unit(s) reserved by unpaid orders.`,
      { stockOnHand, stockReserved, minimumDelta: stockReserved - stockOnHand },
    );
  }
}

/** 422: the result would exceed the maximum stock a variant may hold. */
export class StockLimitError extends UnprocessableError {
  constructor(maxStock: number) {
    super("STOCK_LIMIT_EXCEEDED", `On-hand stock cannot exceed ${maxStock}.`, { maxStock });
  }
}

/**
 * NOT an AppError: a release or commit asked for more than is reserved.
 * That can only be a bug in the caller (e.g. releasing an order twice), so it
 * becomes a logged 500 and the caller's transaction rolls back.
 */
export class InventoryInvariantError extends Error {
  constructor(operation: string, line: { variantId: string; quantity: number }) {
    super(`inventory ${operation}: variant ${line.variantId} has fewer than ${line.quantity} reserved unit(s)`);
    this.name = "InventoryInvariantError";
  }
}
