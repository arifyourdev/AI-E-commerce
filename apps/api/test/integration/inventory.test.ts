import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Prisma } from "../../src/common/db/prisma.js";
import { loadEnv } from "../../src/config/env.js";
import { buildContainer, type Container } from "../../src/container.js";
import { InsufficientStockError, InventoryInvariantError, type StockLine } from "../../src/modules/inventory/index.js";
import { silentLogger } from "../support/fakes.js";
import { TEST_DATABASE_URL, TEST_REDIS_URL } from "../support/test-env.js";
import { baseTestEnv } from "../support/test-keys.js";

/**
 * Inventory against real Postgres: conditional UPDATEs, row locks, CHECK
 * constraints and real concurrency (many connections at once).
 */
let container: Container;
let app: Express;
let adminAuth: string;
let customerAuth: string;
let adminId: string;

beforeAll(async () => {
  container = buildContainer(
    loadEnv({ ...baseTestEnv, DATABASE_URL: TEST_DATABASE_URL, REDIS_URL: TEST_REDIS_URL, RATE_LIMIT_GLOBAL_MAX: "100000" }),
    silentLogger,
  );
  await container.connect();
  app = container.createHttpApp();
});

async function resetData() {
  await container.prisma.$executeRaw`TRUNCATE inventory_movements, product_variants, products, categories CASCADE`;
  await container.prisma.user.deleteMany();
}

afterAll(async () => {
  await resetData();
  await container.dispose();
});

beforeEach(async () => {
  await resetData();
  await container.redis.flushdb();
  const admin = await container.prisma.user.create({
    data: { email: "admin@example.com", name: "Admin", passwordHash: "x", role: "ADMIN" },
  });
  adminId = admin.id;
  adminAuth = `Bearer ${await container.accessTokens.sign({ id: admin.id, role: "ADMIN" })}`;
  customerAuth = `Bearer ${await container.accessTokens.sign({ id: admin.id, role: "CUSTOMER" })}`;
});

// --- helpers -------------------------------------------------------------------

const inv = {
  get: (path: string) => request(app).get(`/api/v1/admin/inventory${path}`).set("Authorization", adminAuth),
  adjust: (variantId: string, body: object) =>
    request(app).post(`/api/v1/admin/inventory/variants/${variantId}/adjustments`).set("Authorization", adminAuth).send(body),
};

type Created = { id: string; slug: string; variants: Array<{ id: string; sku: string }> };

async function createProduct(name: string, variants: Array<{ sku: string; size?: string; stock: number; threshold?: number }>) {
  const withOptions = variants.some((v) => v.size);
  const res = await request(app)
    .post("/api/v1/admin/products")
    .set("Authorization", adminAuth)
    .send({
      name,
      ...(withOptions ? { options: [{ name: "Size", values: variants.map((v) => v.size) }] } : {}),
      variants: variants.map((v) => ({
        sku: v.sku,
        ...(v.size ? { options: { Size: v.size } } : {}),
        priceCents: 1000,
        initialStock: v.stock,
        ...(v.threshold !== undefined ? { lowStockThreshold: v.threshold } : {}),
      })),
    });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const product = res.body.product as Created;
  const bySku = Object.fromEntries(product.variants.map((v) => [v.sku, v.id]));
  return { product, id: (sku: string) => bySku[sku]! };
}

/** One transaction per call, like a checkout. Generous waits: tests open many at once. */
const inTx = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) =>
  container.prisma.$transaction(fn, { maxWait: 15_000, timeout: 15_000 });

const reserve = (lines: StockLine[]) => inTx((tx) => container.inventory.reserve(lines, tx));

async function stockOf(variantId: string) {
  return container.prisma.productVariant.findUniqueOrThrow({
    where: { id: variantId },
    select: { stockOnHand: true, stockReserved: true },
  });
}

// --- admin HTTP ------------------------------------------------------------------

describe("admin access", () => {
  it("requires a token (401) and the ADMIN role (403); responses are no-store", async () => {
    expect((await request(app).get("/api/v1/admin/inventory/low-stock")).status).toBe(401);
    const res = await request(app).get("/api/v1/admin/inventory/low-stock").set("Authorization", customerAuth);
    expect(res.status).toBe(403);
    expect((await inv.get("/low-stock")).headers["cache-control"]).toBe("no-store");
  });
});

describe("stock adjustments (INV-2)", () => {
  it("shows stock, applies a restock and records who, why and how much", async () => {
    const { id } = await createProduct("Mug", [{ sku: "MUG-1", stock: 10 }]);
    const before = await inv.get(`/variants/${id("MUG-1")}`);
    expect(before.status).toBe(200);
    expect(before.body.stock).toMatchObject({ sku: "MUG-1", productName: "Mug", stockOnHand: 10, stockReserved: 0, available: 10 });

    const res = await inv.adjust(id("MUG-1"), { delta: 5, reason: "RESTOCK", note: "PO-1001", expectedStockOnHand: 10 });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.stock).toMatchObject({ stockOnHand: 15, available: 15, lowStock: false });
    expect(res.body.movement).toMatchObject({ delta: 5, stockAfter: 15, reason: "RESTOCK", note: "PO-1001", actorUserId: adminId });
    expect(typeof res.body.movement.id).toBe("string");

    const history = await inv.get(`/variants/${id("MUG-1")}/movements`);
    expect(history.status).toBe(200);
    expect(history.body.items.map((m: { reason: string; delta: number }) => [m.reason, m.delta])).toEqual([
      ["RESTOCK", 5],
      ["INITIAL_STOCK", 10],
    ]);
    expect(history.body).toMatchObject({ page: 1, limit: 50, hasMore: false });
  });

  it("refuses a stale or double-submitted change with 409 STOCK_CHANGED", async () => {
    const { id } = await createProduct("Mug", [{ sku: "MUG-1", stock: 10 }]);
    const body = { delta: -3, reason: "ADJUSTMENT", note: "count", expectedStockOnHand: 10 };
    expect((await inv.adjust(id("MUG-1"), body)).status).toBe(201);
    const again = await inv.adjust(id("MUG-1"), body);
    expect(again.status).toBe(409);
    expect(again.body.error).toMatchObject({ code: "STOCK_CHANGED", details: { currentStockOnHand: 7 } });
    expect((await stockOf(id("MUG-1"))).stockOnHand).toBe(7);
  });

  it("cannot take on-hand stock below what unpaid orders reserve (422)", async () => {
    const { id } = await createProduct("Mug", [{ sku: "MUG-1", stock: 10 }]);
    await reserve([{ variantId: id("MUG-1"), quantity: 8 }]);
    const res = await inv.adjust(id("MUG-1"), { delta: -5, reason: "ADJUSTMENT", note: "damaged" });
    expect(res.status).toBe(422);
    expect(res.body.error).toMatchObject({
      code: "STOCK_BELOW_RESERVED",
      details: { stockOnHand: 10, stockReserved: 8, minimumDelta: -2 },
    });
    expect((await inv.adjust(id("MUG-1"), { delta: -2, reason: "ADJUSTMENT", note: "damaged" })).status).toBe(201);
  });

  it("validates input and 404s unknown variants", async () => {
    const { id } = await createProduct("Mug", [{ sku: "MUG-1", stock: 1 }]);
    const noNote = await inv.adjust(id("MUG-1"), { delta: -1, reason: "ADJUSTMENT" });
    expect(noNote.status).toBe(400);
    expect(noNote.body.error.code).toBe("VALIDATION_FAILED");
    expect((await inv.adjust(id("MUG-1"), { delta: 1, reason: "SALE" })).status).toBe(400);
    const missing = await inv.adjust("00000000-0000-7000-8000-000000000000", { delta: 1, reason: "RESTOCK" });
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe("VARIANT_NOT_FOUND");
    expect((await inv.get("/variants/00000000-0000-7000-8000-000000000000/movements")).status).toBe(404);
  });

  it("refreshes the cached listing when a variant comes back in stock", async () => {
    const { id } = await createProduct("Kettle", [{ sku: "KETTLE-1", stock: 0 }]);
    const listed = async () =>
      (await request(app).get("/api/v1/products")).body.items.find((p: { name: string }) => p.name === "Kettle").inStock;
    expect(await listed()).toBe(false); // now cached
    expect((await inv.adjust(id("KETTLE-1"), { delta: 3, reason: "RESTOCK" })).status).toBe(201);
    expect(await listed()).toBe(true);
  });

  it("serialises concurrent adjustments: no lost updates, one audit row each", async () => {
    const { id } = await createProduct("Mug", [{ sku: "MUG-1", stock: 0 }]);
    const results = await Promise.all(Array.from({ length: 10 }, () => inv.adjust(id("MUG-1"), { delta: 2, reason: "RESTOCK" })));
    expect(results.map((r) => r.status)).toEqual(Array(10).fill(201));
    expect((await stockOf(id("MUG-1"))).stockOnHand).toBe(20);
    const afters = (await container.prisma.inventoryMovement.findMany({ where: { variantId: id("MUG-1") } }))
      .map((m) => m.stockAfter)
      .sort((a, b) => a - b);
    expect(afters).toEqual([2, 4, 6, 8, 10, 12, 14, 16, 18, 20]);
  });
});

describe("low-stock list (INV-5)", () => {
  it("lists sellable variants at or below their threshold, emptiest first", async () => {
    const { id } = await createProduct("Tee", [
      { sku: "TEE-S", size: "S", stock: 10, threshold: 5 },
      { sku: "TEE-M", size: "M", stock: 5, threshold: 5 },
      { sku: "TEE-L", size: "L", stock: 0, threshold: 5 },
    ]);
    const hidden = await createProduct("Draft", [{ sku: "DRAFT-1", stock: 0 }]);
    await request(app)
      .patch(`/api/v1/admin/products/${hidden.product.id}`)
      .set("Authorization", adminAuth)
      .send({ isActive: false })
      .expect(200);
    // A reservation lowers AVAILABLE stock: S drops to 4 available.
    await reserve([{ variantId: id("TEE-S"), quantity: 6 }]);

    const res = await inv.get("/low-stock");
    expect(res.status).toBe(200);
    expect(res.body.items.map((v: { sku: string; available: number }) => [v.sku, v.available])).toEqual([
      ["TEE-L", 0],
      ["TEE-S", 4],
      ["TEE-M", 5],
    ]);
    expect(res.body.items[0]).toMatchObject({ productName: "Tee", optionSignature: "size=l", lowStock: true });

    const paged = await inv.get("/low-stock?limit=2");
    expect(paged.body).toMatchObject({ limit: 2, hasMore: true });
    expect(paged.body.items).toHaveLength(2);
  });
});

// --- the stock API used by cart and orders -----------------------------------------

describe("reserve / release / commitSale / restock (INV-3, INV-4)", () => {
  it("is all-or-nothing: one short line rolls back the others", async () => {
    const { id } = await createProduct("Tee", [
      { sku: "TEE-S", size: "S", stock: 5 },
      { sku: "TEE-M", size: "M", stock: 1 },
    ]);
    const err = await reserve([
      { variantId: id("TEE-S"), quantity: 2 },
      { variantId: id("TEE-M"), quantity: 3 },
    ]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InsufficientStockError);
    expect((err as InsufficientStockError).shortages).toEqual([{ variantId: id("TEE-M"), requested: 3, available: 1 }]);
    expect((await stockOf(id("TEE-S"))).stockReserved).toBe(0); // rolled back
  });

  it("never reserves stock that is not for sale (inactive variant, inactive or deleted product)", async () => {
    const a = await createProduct("Inactive variant", [{ sku: "IV-1", stock: 5 }]);
    await request(app).patch(`/api/v1/admin/variants/${a.id("IV-1")}`).set("Authorization", adminAuth).send({ isActive: false }).expect(200);
    const b = await createProduct("Deleted", [{ sku: "DEL-1", stock: 5 }]);
    await request(app).delete(`/api/v1/admin/products/${b.product.id}`).set("Authorization", adminAuth).expect(204);

    for (const variantId of [a.id("IV-1"), b.id("DEL-1")]) {
      const err = await reserve([{ variantId, quantity: 1 }]).catch((e: unknown) => e);
      expect((err as InsufficientStockError).shortages).toEqual([{ variantId, requested: 1, available: 0 }]);
    }
    expect(await container.inventory.getAvailable([a.id("IV-1"), b.id("DEL-1")])).toEqual(
      new Map([
        [a.id("IV-1"), 0],
        [b.id("DEL-1"), 0],
      ]),
    );
  });

  it("walks a full order life: reserve → commitSale (SALE) → restock on refund (REFUND_RESTOCK)", async () => {
    const { id } = await createProduct("Mug", [{ sku: "MUG-1", stock: 5 }]);
    const lines = [{ variantId: id("MUG-1"), quantity: 2 }];
    const orderId = "0193f000-0000-7000-8000-000000000001";

    await reserve(lines);
    expect(await stockOf(id("MUG-1"))).toEqual({ stockOnHand: 5, stockReserved: 2 });
    expect((await container.inventory.getAvailable([id("MUG-1")])).get(id("MUG-1"))).toBe(3);

    await inTx((tx) => container.inventory.commitSale(lines, orderId, tx));
    expect(await stockOf(id("MUG-1"))).toEqual({ stockOnHand: 3, stockReserved: 0 });

    await inTx((tx) => container.inventory.restock(lines, orderId, adminId, tx));
    expect(await stockOf(id("MUG-1"))).toEqual({ stockOnHand: 5, stockReserved: 0 });

    const history = (await inv.get(`/variants/${id("MUG-1")}/movements`)).body.items;
    expect(history.map((m: { reason: string; delta: number; stockAfter: number; orderId: string | null }) => [m.reason, m.delta, m.stockAfter, m.orderId])).toEqual([
      ["REFUND_RESTOCK", 2, 5, orderId],
      ["SALE", -2, 3, orderId],
      ["INITIAL_STOCK", 5, 5, null],
    ]);
  });

  it("release returns reserved units; releasing twice is refused and changes nothing", async () => {
    const { id } = await createProduct("Mug", [{ sku: "MUG-1", stock: 5 }]);
    const lines = [{ variantId: id("MUG-1"), quantity: 2 }];
    await reserve(lines);
    await inTx((tx) => container.inventory.release(lines, tx));
    await expect(inTx((tx) => container.inventory.release(lines, tx))).rejects.toBeInstanceOf(InventoryInvariantError);
    expect(await stockOf(id("MUG-1"))).toEqual({ stockOnHand: 5, stockReserved: 0 });
  });
});

describe("concurrency (real connections)", () => {
  it("30 concurrent checkouts for 5 units: exactly 5 succeed, nothing oversold", async () => {
    const { id } = await createProduct("Last Mug", [{ sku: "LAST-1", stock: 5 }]);
    const results = await Promise.allSettled(Array.from({ length: 30 }, () => reserve([{ variantId: id("LAST-1"), quantity: 1 }])));

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(5);
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(rejected).toHaveLength(25);
    for (const r of rejected) expect(r.reason).toBeInstanceOf(InsufficientStockError);
    expect(await stockOf(id("LAST-1"))).toEqual({ stockOnHand: 5, stockReserved: 5 });
  });

  it("multi-line checkouts listing the same variants in opposite orders never deadlock", async () => {
    const { id } = await createProduct("Pair", [
      { sku: "PAIR-A", size: "A", stock: 1000 },
      { sku: "PAIR-B", size: "B", stock: 1000 },
    ]);
    const a = { variantId: id("PAIR-A"), quantity: 1 };
    const b = { variantId: id("PAIR-B"), quantity: 1 };
    // Without the ID ordering, A-then-B racing B-then-A is the classic deadlock (Postgres error 40P01).
    const results = await Promise.allSettled(Array.from({ length: 40 }, (_, i) => reserve(i % 2 ? [a, b] : [b, a])));

    expect(results.filter((r) => r.status === "rejected")).toEqual([]);
    expect(await stockOf(id("PAIR-A"))).toEqual({ stockOnHand: 1000, stockReserved: 40 });
    expect(await stockOf(id("PAIR-B"))).toEqual({ stockOnHand: 1000, stockReserved: 40 });
  });

  it("admin adjustments racing checkouts keep the counters consistent", async () => {
    const { id } = await createProduct("Busy", [{ sku: "BUSY-1", stock: 10 }]);
    const v = id("BUSY-1");
    await Promise.all([
      ...Array.from({ length: 10 }, () => reserve([{ variantId: v, quantity: 1 }])),
      ...Array.from({ length: 10 }, () => inv.adjust(v, { delta: 1, reason: "RESTOCK" }).expect(201)),
    ]);
    expect(await stockOf(v)).toEqual({ stockOnHand: 20, stockReserved: 10 });
  });

  it("the database CHECK still refuses an oversell that bypasses the service", async () => {
    const { id } = await createProduct("Guarded", [{ sku: "GUARD-1", stock: 1 }]);
    await expect(
      container.prisma.$executeRaw`UPDATE product_variants SET stock_reserved = 2 WHERE id = ${id("GUARD-1")}::uuid`,
    ).rejects.toThrow();
    expect(await stockOf(id("GUARD-1"))).toEqual({ stockOnHand: 1, stockReserved: 0 });
  });
});
