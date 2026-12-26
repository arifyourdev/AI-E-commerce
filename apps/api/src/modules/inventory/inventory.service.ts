import type { Db } from "../../common/db/prisma.js";
import type { Logger } from "../../common/logger.js";
import { InsufficientStockError, InventoryInvariantError, type StockShortage } from "./inventory.errors.js";
import type { InventoryRepository } from "./inventory.repository.js";
import type { StockLevel, StockLine } from "./inventory.types.js";

export type InventoryDeps = { inventory: InventoryRepository; logger: Logger };

/**
 * The stock API other modules use (cart, orders, payments).
 *
 * Every method takes the CALLER's transaction, so "create order + reserve
 * stock" or "mark paid + commit stock" is all-or-nothing. When a method
 * throws, the caller must let the error escape the transaction callback so
 * that everything rolls back (the TransactionRunner does this).
 *
 * Lines are merged per variant and processed in variant-ID order. Two
 * checkouts that share variants therefore lock rows in the same order and
 * cannot deadlock.
 */
export class InventoryService {
  constructor(private readonly deps: InventoryDeps) {}

  /**
   * Reserves every line or none (INV-3, INV-4). Throws InsufficientStockError
   * listing EVERY line that is short, so the buyer sees all problems at once.
   */
  async reserve(lines: StockLine[], tx: Db): Promise<void> {
    const shortages: StockLine[] = [];
    for (const line of normalizeLines(lines)) {
      const level = await this.deps.inventory.reserve(line.variantId, line.quantity, tx);
      if (level) this.logLowStockCrossing(level, line.quantity);
      else shortages.push(line);
    }
    if (shortages.length === 0) return;

    const available = await this.deps.inventory.findAvailable(
      shortages.map((s) => s.variantId),
      tx,
    );
    throw new InsufficientStockError(
      shortages.map<StockShortage>((s) => ({
        variantId: s.variantId,
        requested: s.quantity,
        available: Math.max(0, available.get(s.variantId) ?? 0),
      })),
    );
  }

  /** Gives reserved units back (payment failed, order cancelled or expired). */
  async release(lines: StockLine[], tx: Db): Promise<void> {
    for (const line of normalizeLines(lines)) {
      const level = await this.deps.inventory.release(line.variantId, line.quantity, tx);
      if (!level) throw new InventoryInvariantError("release", line);
    }
  }

  /** Payment captured: reserved units leave the warehouse. Writes SALE movements. */
  async commitSale(lines: StockLine[], orderId: string, tx: Db): Promise<void> {
    const movements = [];
    for (const line of normalizeLines(lines)) {
      const level = await this.deps.inventory.commitSale(line.variantId, line.quantity, tx);
      if (!level) throw new InventoryInvariantError("commitSale", line);
      movements.push({
        variantId: line.variantId,
        delta: -line.quantity,
        stockAfter: level.stockOnHand,
        reason: "SALE" as const,
        orderId,
        actorUserId: null,
        note: null,
      });
    }
    await this.deps.inventory.insertMovements(movements, tx);
  }

  /** Refunded goods go back on hand (PAY-7). Writes REFUND_RESTOCK movements. */
  async restock(lines: StockLine[], orderId: string, actorUserId: string | null, tx: Db): Promise<void> {
    const movements = [];
    for (const line of normalizeLines(lines)) {
      const level = await this.deps.inventory.restock(line.variantId, line.quantity, tx);
      if (!level) throw new InventoryInvariantError("restock", line);
      movements.push({
        variantId: line.variantId,
        delta: line.quantity,
        stockAfter: level.stockOnHand,
        reason: "REFUND_RESTOCK" as const,
        orderId,
        actorUserId,
        note: null,
      });
    }
    await this.deps.inventory.insertMovements(movements, tx);
  }

  /**
   * Units that can be reserved right now, per variant (0 for unknown or not
   * for sale). For the cart (CART-3): a hint, NOT a guarantee; only reserve()
   * decides.
   */
  getAvailable(variantIds: string[], db?: Db): Promise<Map<string, number>> {
    return this.deps.inventory.findAvailable([...new Set(variantIds)], db);
  }

  /** INV-5: a structured log line when a reservation takes a variant to or below its threshold. */
  private logLowStockCrossing(after: StockLevel, reservedQty: number): void {
    const availableAfter = after.stockOnHand - after.stockReserved;
    const availableBefore = availableAfter + reservedQty;
    if (availableAfter <= after.lowStockThreshold && availableBefore > after.lowStockThreshold) {
      this.deps.logger.warn(
        { event: "inventory.low_stock", variantId: after.variantId, available: availableAfter, threshold: after.lowStockThreshold },
        "variant reached its low-stock threshold",
      );
    }
  }
}

/**
 * Validates and canonicalises lines: positive integer quantities, one line
 * per variant (quantities summed), sorted by variant ID (deadlock-free lock order).
 * Bad input here is a programming error in the calling module, not user input.
 */
export function normalizeLines(lines: StockLine[]): StockLine[] {
  const merged = new Map<string, number>();
  for (const line of lines) {
    // Lower case: the same UUID must sort the same way for every caller.
    const variantId = line.variantId.toLowerCase();
    const { quantity } = line;
    if (!Number.isSafeInteger(quantity) || quantity <= 0) {
      throw new Error(`inventory: quantity must be a positive integer (variant ${variantId}, got ${quantity})`);
    }
    merged.set(variantId, (merged.get(variantId) ?? 0) + quantity);
  }
  return [...merged.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([variantId, quantity]) => ({ variantId, quantity }));
}
