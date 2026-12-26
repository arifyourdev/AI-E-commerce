import type { TransactionRunner } from "../../common/db/prisma.js";
import { NotFoundError } from "../../common/errors/index.js";
import type { Logger } from "../../common/logger.js";
import { StockBelowReservedError, StockChangedError, StockLimitError } from "./inventory.errors.js";
import type { InventoryRepository } from "./inventory.repository.js";
import { MAX_STOCK, type AdjustStockInput, type PageQuery } from "./inventory.schemas.js";
import type { Movement, Page, VariantStockView } from "./inventory.types.js";

/** Lets the catalog drop its cached pages; injected so inventory does not depend on catalog internals. */
export type StockChangeListener = { invalidate(): Promise<void> };

export type InventoryAdminDeps = {
  inventory: InventoryRepository;
  transaction: TransactionRunner;
  /** Called after commit when a variant goes in or out of stock (listing pages carry an in-stock flag). */
  catalogCache: StockChangeListener;
  logger: Logger;
};

export type AdjustmentResult = { stock: VariantStockView; movement: Movement };

/** Admin inventory operations (INV-2, INV-5). Every change writes an audit row in the same transaction. */
export class InventoryAdminService {
  constructor(private readonly deps: InventoryAdminDeps) {}

  async getStock(variantId: string): Promise<VariantStockView> {
    const view = await this.deps.inventory.findView(variantId);
    if (!view) throw new NotFoundError("Variant");
    return view;
  }

  /**
   * Changes on-hand stock by `delta`. The row is locked first, so the checks
   * below and the write see the same numbers even while checkouts run.
   */
  async adjustStock(variantId: string, input: AdjustStockInput, actorUserId: string): Promise<AdjustmentResult> {
    const { before, result } = await this.deps.transaction(async (tx) => {
      const before = await this.deps.inventory.lockForAdjustment(variantId, tx);
      if (!before) throw new NotFoundError("Variant");
      if (input.expectedStockOnHand !== undefined && input.expectedStockOnHand !== before.stockOnHand) {
        throw new StockChangedError(before.stockOnHand);
      }
      const stockOnHand = before.stockOnHand + input.delta;
      if (stockOnHand < before.stockReserved) throw new StockBelowReservedError(before.stockOnHand, before.stockReserved);
      if (stockOnHand > MAX_STOCK) throw new StockLimitError(MAX_STOCK);

      await this.deps.inventory.setOnHand(variantId, stockOnHand, tx);
      const [movement] = await this.deps.inventory.insertMovements(
        [
          {
            variantId,
            delta: input.delta,
            stockAfter: stockOnHand,
            reason: input.reason,
            orderId: null,
            actorUserId,
            note: input.note ?? null,
          },
        ],
        tx,
      );
      const available = stockOnHand - before.stockReserved;
      const stock: VariantStockView = {
        ...before,
        stockOnHand,
        available,
        lowStock: available <= before.lowStockThreshold,
      };
      return { before, result: { stock, movement: movement! } };
    });

    // Only an in-stock ↔ out-of-stock flip changes what listings show.
    if (before.available > 0 !== result.stock.available > 0) await this.deps.catalogCache.invalidate();
    this.deps.logger.info(
      { event: "inventory.adjusted", variantId, delta: input.delta, reason: input.reason, actorUserId },
      "stock adjusted",
    );
    return result;
  }

  async listMovements(variantId: string, { page, limit }: PageQuery): Promise<Page<Movement>> {
    // 404 for an unknown variant instead of an empty page.
    await this.getStock(variantId);
    const { items, hasMore } = await this.deps.inventory.listMovements(variantId, page, limit);
    return { items, page, limit, hasMore };
  }

  /** INV-5 / ADM-2: sellable variants at or below their threshold, emptiest first. */
  /** For the dashboard (ADM-1/ADM-2): how many variants are on the low-stock list. */
  countLowStock(): Promise<number> {
    return this.deps.inventory.countLowStock();
  }

  async listLowStock({ page, limit }: PageQuery): Promise<Page<VariantStockView>> {
    const { items, hasMore } = await this.deps.inventory.listLowStock(page, limit);
    return { items, page, limit, hasMore };
  }
}
