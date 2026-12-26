import { describe, expect, it, vi } from "vitest";
import type { Db } from "../../src/common/db/prisma.js";
import type { Logger } from "../../src/common/logger.js";
import {
  InsufficientStockError,
  InventoryAdminService,
  InventoryInvariantError,
  InventoryService,
  normalizeLines,
  StockBelowReservedError,
  StockChangedError,
  StockLimitError,
  type InventoryRepository,
  type Movement,
  type NewMovement,
  type StockLevel,
  type VariantStockView,
} from "../../src/modules/inventory/index.js";

/**
 * In-memory repository with the same conditions as the SQL: proves the
 * service logic (ordering, merging, all-or-nothing reporting, audit rows).
 * The SQL itself is proven against Postgres in test/integration/inventory.test.ts.
 */
type Row = { onHand: number; reserved: number; threshold: number; sellable: boolean };

class MemoryInventory implements InventoryRepository {
  rows = new Map<string, Row>();
  movements: NewMovement[] = [];
  calls: string[] = [];

  add(id: string, onHand: number, opts: Partial<Row> = {}) {
    this.rows.set(id, { onHand, reserved: 0, threshold: 2, sellable: true, ...opts });
  }
  private level(id: string): StockLevel {
    const r = this.rows.get(id)!;
    return { variantId: id, stockOnHand: r.onHand, stockReserved: r.reserved, lowStockThreshold: r.threshold };
  }
  async reserve(id: string, qty: number) {
    this.calls.push(`reserve:${id}`);
    const r = this.rows.get(id);
    if (!r || !r.sellable || r.onHand - r.reserved < qty) return null;
    r.reserved += qty;
    return this.level(id);
  }
  async release(id: string, qty: number) {
    const r = this.rows.get(id);
    if (!r || r.reserved < qty) return null;
    r.reserved -= qty;
    return this.level(id);
  }
  async commitSale(id: string, qty: number) {
    const r = this.rows.get(id);
    if (!r || r.reserved < qty) return null;
    r.reserved -= qty;
    r.onHand -= qty;
    return this.level(id);
  }
  async restock(id: string, qty: number) {
    const r = this.rows.get(id);
    if (!r) return null;
    r.onHand += qty;
    return this.level(id);
  }
  async findAvailable(ids: string[]) {
    return new Map(ids.map((id) => {
      const r = this.rows.get(id);
      return [id, r && r.sellable ? r.onHand - r.reserved : 0];
    }));
  }
  private view(id: string): VariantStockView | null {
    const r = this.rows.get(id);
    if (!r) return null;
    const available = r.onHand - r.reserved;
    return {
      variantId: id, productId: "p", productName: "Mug", sku: "MUG", optionSignature: "",
      stockOnHand: r.onHand, stockReserved: r.reserved, available,
      lowStockThreshold: r.threshold, lowStock: available <= r.threshold, isActive: r.sellable,
    };
  }
  async lockForAdjustment(id: string) {
    return this.view(id);
  }
  async setOnHand(id: string, onHand: number) {
    this.rows.get(id)!.onHand = onHand;
  }
  async insertMovements(rows: NewMovement[]): Promise<Movement[]> {
    this.movements.push(...rows);
    return rows.map((m, i) => ({ ...m, id: String(this.movements.length - rows.length + i + 1), createdAt: new Date(0) }));
  }
  async findView(id: string) {
    return this.view(id);
  }
  async listMovements() {
    return { items: [], hasMore: false };
  }
  async countLowStock() {
    return 0;
  }
  async listLowStock() {
    return { items: [], hasMore: false };
  }
}

const tx = {} as Db;
const A = "00000000-0000-7000-8000-00000000000a";
const B = "00000000-0000-7000-8000-00000000000b";
const C = "00000000-0000-7000-8000-00000000000c";

function spyLogger() {
  return { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger & {
    warn: ReturnType<typeof vi.fn>;
  };
}

function setup() {
  const repo = new MemoryInventory();
  const logger = spyLogger();
  return { repo, logger, service: new InventoryService({ inventory: repo, logger }) };
}

describe("normalizeLines", () => {
  it("merges duplicate variants and sorts by ID (deadlock-free lock order)", () => {
    expect(
      normalizeLines([
        { variantId: C, quantity: 1 },
        { variantId: A, quantity: 2 },
        { variantId: C.toUpperCase(), quantity: 3 },
      ]),
    ).toEqual([
      { variantId: A, quantity: 2 },
      { variantId: C, quantity: 4 },
    ]);
  });

  it.each([0, -1, 1.5, Number.NaN])("rejects quantity %s as a programming error", (quantity) => {
    expect(() => normalizeLines([{ variantId: A, quantity }])).toThrow(/positive integer/);
  });
});

describe("InventoryService.reserve", () => {
  it("reserves every line, in variant-ID order", async () => {
    const { repo, service } = setup();
    repo.add(A, 5);
    repo.add(B, 5);
    await service.reserve([{ variantId: B, quantity: 2 }, { variantId: A, quantity: 1 }], tx);
    expect(repo.calls).toEqual([`reserve:${A}`, `reserve:${B}`]);
    expect(repo.rows.get(A)!.reserved).toBe(1);
    expect(repo.rows.get(B)!.reserved).toBe(2);
  });

  it("reports EVERY short line with what is available (unknown and unsellable count as 0)", async () => {
    const { repo, service } = setup();
    repo.add(A, 1);
    repo.add(B, 9, { sellable: false });
    const err = await service
      .reserve([{ variantId: A, quantity: 3 }, { variantId: B, quantity: 1 }, { variantId: C, quantity: 1 }], tx)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InsufficientStockError);
    expect((err as InsufficientStockError).status).toBe(409);
    expect((err as InsufficientStockError).code).toBe("INSUFFICIENT_STOCK");
    expect((err as InsufficientStockError).shortages).toEqual([
      { variantId: A, requested: 3, available: 1 },
      { variantId: B, requested: 1, available: 0 },
      { variantId: C, requested: 1, available: 0 },
    ]);
  });

  it("checks the merged quantity, not each duplicate line separately", async () => {
    const { repo, service } = setup();
    repo.add(A, 3);
    await expect(
      service.reserve([{ variantId: A, quantity: 2 }, { variantId: A, quantity: 2 }], tx),
    ).rejects.toBeInstanceOf(InsufficientStockError);
  });

  it("logs inventory.low_stock once, when a reservation crosses the threshold", async () => {
    const { repo, logger, service } = setup();
    repo.add(A, 5, { threshold: 2 });
    await service.reserve([{ variantId: A, quantity: 2 }], tx); // 3 left: above threshold
    expect(logger.warn).not.toHaveBeenCalled();
    await service.reserve([{ variantId: A, quantity: 1 }], tx); // 2 left: crosses
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0]![0]).toMatchObject({ event: "inventory.low_stock", variantId: A, available: 2 });
    await service.reserve([{ variantId: A, quantity: 1 }], tx); // already below: no repeat
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});

describe("InventoryService.release / commitSale / restock", () => {
  it("release gives reserved units back", async () => {
    const { repo, service } = setup();
    repo.add(A, 5);
    await service.reserve([{ variantId: A, quantity: 3 }], tx);
    await service.release([{ variantId: A, quantity: 3 }], tx);
    expect(repo.rows.get(A)).toMatchObject({ onHand: 5, reserved: 0 });
  });

  it("releasing more than is reserved is a bug (InventoryInvariantError, not a 4xx)", async () => {
    const { repo, service } = setup();
    repo.add(A, 5);
    await expect(service.release([{ variantId: A, quantity: 1 }], tx)).rejects.toBeInstanceOf(InventoryInvariantError);
  });

  it("commitSale moves reserved units out and writes SALE movements with the order", async () => {
    const { repo, service } = setup();
    repo.add(A, 5);
    repo.add(B, 4);
    await service.reserve([{ variantId: A, quantity: 2 }, { variantId: B, quantity: 1 }], tx);
    await service.commitSale([{ variantId: B, quantity: 1 }, { variantId: A, quantity: 2 }], "order-1", tx);
    expect(repo.rows.get(A)).toMatchObject({ onHand: 3, reserved: 0 });
    expect(repo.movements).toEqual([
      { variantId: A, delta: -2, stockAfter: 3, reason: "SALE", orderId: "order-1", actorUserId: null, note: null },
      { variantId: B, delta: -1, stockAfter: 3, reason: "SALE", orderId: "order-1", actorUserId: null, note: null },
    ]);
  });

  it("commitSale without a reservation is a bug", async () => {
    const { repo, service } = setup();
    repo.add(A, 5);
    await expect(service.commitSale([{ variantId: A, quantity: 1 }], "o", tx)).rejects.toBeInstanceOf(InventoryInvariantError);
  });

  it("restock adds on-hand stock and writes REFUND_RESTOCK movements", async () => {
    const { repo, service } = setup();
    repo.add(A, 0);
    await service.restock([{ variantId: A, quantity: 2 }], "order-1", "admin-1", tx);
    expect(repo.rows.get(A)!.onHand).toBe(2);
    expect(repo.movements[0]).toMatchObject({ delta: 2, stockAfter: 2, reason: "REFUND_RESTOCK", actorUserId: "admin-1" });
  });
});

describe("InventoryAdminService.adjustStock", () => {
  function adminSetup() {
    const repo = new MemoryInventory();
    const catalogCache = { invalidate: vi.fn(async () => {}) };
    const service = new InventoryAdminService({
      inventory: repo,
      transaction: (fn) => fn(tx as never),
      catalogCache,
      logger: spyLogger(),
    });
    return { repo, catalogCache, service };
  }

  it("applies the delta, audits it with the actor and returns the new stock", async () => {
    const { repo, service } = adminSetup();
    repo.add(A, 3);
    const result = await service.adjustStock(A, { delta: 7, reason: "RESTOCK", note: "PO-17" }, "admin-1");
    expect(result.stock).toMatchObject({ stockOnHand: 10, available: 10, lowStock: false });
    expect(result.movement).toMatchObject({ delta: 7, stockAfter: 10, reason: "RESTOCK", actorUserId: "admin-1", note: "PO-17" });
  });

  it("refuses a stale view (expectedStockOnHand) with 409 STOCK_CHANGED", async () => {
    const { repo, service } = adminSetup();
    repo.add(A, 3);
    await expect(
      service.adjustStock(A, { delta: 1, reason: "RESTOCK", expectedStockOnHand: 4 }, "admin-1"),
    ).rejects.toBeInstanceOf(StockChangedError);
    expect(repo.movements).toHaveLength(0);
  });

  it("refuses to go below reserved stock (422) and above the maximum (422)", async () => {
    const { repo, service } = adminSetup();
    repo.add(A, 5, { reserved: 4 });
    await expect(service.adjustStock(A, { delta: -2, reason: "ADJUSTMENT", note: "x" }, "a")).rejects.toBeInstanceOf(
      StockBelowReservedError,
    );
    await expect(service.adjustStock(A, { delta: 1_000_000, reason: "RESTOCK" }, "a")).rejects.toBeInstanceOf(StockLimitError);
  });

  it("404s an unknown variant", async () => {
    const { service } = adminSetup();
    await expect(service.adjustStock(A, { delta: 1, reason: "RESTOCK" }, "a")).rejects.toMatchObject({
      status: 404,
      code: "VARIANT_NOT_FOUND",
    });
  });

  it("invalidates the catalog cache only when a variant goes in or out of stock", async () => {
    const { repo, catalogCache, service } = adminSetup();
    repo.add(A, 0);
    await service.adjustStock(A, { delta: 5, reason: "RESTOCK" }, "a"); // 0 → 5: flips
    await service.adjustStock(A, { delta: 5, reason: "RESTOCK" }, "a"); // 5 → 10: no flip
    await service.adjustStock(A, { delta: -10, reason: "ADJUSTMENT", note: "lost" }, "a"); // 10 → 0: flips
    expect(catalogCache.invalidate).toHaveBeenCalledTimes(2);
  });
});
