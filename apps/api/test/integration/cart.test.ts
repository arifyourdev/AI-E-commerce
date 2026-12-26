import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sha256Hex } from "../../src/common/security/tokens.js";
import { loadEnv } from "../../src/config/env.js";
import { buildContainer, type Container } from "../../src/container.js";
import { deleteAbandonedGuestCarts } from "../../src/jobs/cleanup-guest-carts.job.js";
import { MAX_CART_LINES, PrismaCartRepository } from "../../src/modules/cart/index.js";
import { silentLogger } from "../support/fakes.js";
import { TEST_DATABASE_URL, TEST_REDIS_URL } from "../support/test-env.js";
import { baseTestEnv, TEST_APP_ORIGIN } from "../support/test-keys.js";

/** Carts over HTTP against real Postgres: cookies, CSRF, stock limits, merging, concurrency. */
let container: Container;
let app: Express;
let adminAuth: string;
let customerAuth: string;
let customerId: string;

beforeAll(async () => {
  container = buildContainer(
    loadEnv({ ...baseTestEnv, DATABASE_URL: TEST_DATABASE_URL, REDIS_URL: TEST_REDIS_URL, RATE_LIMIT_GLOBAL_MAX: "100000", RATE_LIMIT_CART_MAX: "100000" }),
    silentLogger,
  );
  await container.connect();
  app = container.createHttpApp();
});

async function resetData() {
  await container.prisma.$executeRaw`TRUNCATE carts, inventory_movements, product_variants, products, categories CASCADE`;
  await container.prisma.user.deleteMany();
}

afterAll(async () => {
  await resetData();
  await container.dispose();
});

beforeEach(async () => {
  await resetData();
  await container.redis.flushdb();
  const admin = await container.prisma.user.create({ data: { email: "admin@example.com", name: "Admin", passwordHash: "x", role: "ADMIN" } });
  const customer = await container.prisma.user.create({ data: { email: "c@example.com", name: "C", passwordHash: "x" } });
  customerId = customer.id;
  adminAuth = `Bearer ${await container.accessTokens.sign({ id: admin.id, role: "ADMIN" })}`;
  customerAuth = `Bearer ${await container.accessTokens.sign({ id: customer.id, role: "CUSTOMER" })}`;
});

// --- helpers -------------------------------------------------------------------

type Who = { auth?: string; cookie?: string };
const SAME_ORIGIN = { "X-Requested-With": "XMLHttpRequest", Origin: TEST_APP_ORIGIN };

function withWho(req: request.Test, who: Who = {}) {
  if (who.auth) req.set("Authorization", who.auth);
  if (who.cookie) req.set("Cookie", `cart_token=${who.cookie}`);
  return req;
}
const cart = {
  get: (who?: Who) => withWho(request(app).get("/api/v1/cart"), who),
  add: (body: object, who?: Who) => withWho(request(app).post("/api/v1/cart/items").set(SAME_ORIGIN).send(body), who),
  update: (variantId: string, quantity: number, who?: Who) =>
    withWho(request(app).patch(`/api/v1/cart/items/${variantId}`).set(SAME_ORIGIN).send({ quantity }), who),
  remove: (variantId: string, who?: Who) => withWho(request(app).delete(`/api/v1/cart/items/${variantId}`).set(SAME_ORIGIN), who),
  clear: (who?: Who) => withWho(request(app).delete("/api/v1/cart").set(SAME_ORIGIN), who),
};

/** The cart_token cookie set by a response, or undefined; null when the response clears it. */
function cartCookie(res: request.Response): { value: string; raw: string } | null | undefined {
  const raw = ([] as string[]).concat(res.headers["set-cookie"] ?? []).find((c) => c.startsWith("cart_token="));
  if (!raw) return undefined;
  const value = raw.slice("cart_token=".length, raw.indexOf(";"));
  return value ? { value, raw } : null;
}

async function createProduct(name: string, variants: Array<{ sku: string; size?: string; stock: number; price?: number }>) {
  const withOptions = variants.some((v) => v.size);
  const res = await request(app)
    .post("/api/v1/admin/products")
    .set("Authorization", adminAuth)
    .send({
      name,
      images: [{ url: `/images/${name}.jpg`, alt: name }],
      ...(withOptions ? { options: [{ name: "Size", values: variants.map((v) => v.size) }] } : {}),
      variants: variants.map((v) => ({
        sku: v.sku,
        ...(v.size ? { options: { Size: v.size } } : {}),
        priceCents: v.price ?? 1000,
        initialStock: v.stock,
      })),
    });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const product = res.body.product as { id: string; variants: Array<{ id: string; sku: string }> };
  const bySku = Object.fromEntries(product.variants.map((v) => [v.sku, v.id]));
  return { productId: product.id, id: (sku: string) => bySku[sku]! };
}

const items = (res: request.Response) =>
  (res.body.cart.items as Array<{ sku: string; quantity: number }>).map((i) => [i.sku, i.quantity]);

// --- guest carts -------------------------------------------------------------------

describe("guest cart (cookie)", () => {
  it("does not create a cart (or a cookie) just for viewing", async () => {
    const res = await cart.get();
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body).toEqual({
      cart: { items: [], itemCount: 0, subtotalCents: 0, currency: "USD", canCheckout: false },
      warnings: [],
    });
    expect(cartCookie(res)).toBeUndefined();
    expect(await container.prisma.cart.count()).toBe(0);
  });

  it("creates the cart on the first add, with a secure cookie; only the token's hash is stored", async () => {
    const { id } = await createProduct("Mug", [{ sku: "MUG-1", stock: 10, price: 1499 }]);
    const res = await cart.add({ variantId: id("MUG-1"), quantity: 2 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const cookie = cartCookie(res)!;
    expect(cookie.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(cookie.raw).toMatch(/HttpOnly/);
    expect(cookie.raw).toMatch(/Secure/);
    expect(cookie.raw).toMatch(/SameSite=Lax/);
    expect(cookie.raw).toMatch(/Path=\/api\/v1(;|$)/);
    expect(cookie.raw).toMatch(/Max-Age=2592000/);

    expect(res.body.cart).toMatchObject({ itemCount: 2, subtotalCents: 2998, canCheckout: true });
    expect(res.body.cart.items[0]).toMatchObject({
      sku: "MUG-1",
      productName: "Mug",
      productSlug: "mug",
      unitPriceCents: 1499,
      lineTotalCents: 2998,
      image: { url: "/images/Mug.jpg", alt: "Mug" },
      status: "OK",
    });

    const stored = await container.prisma.cart.findFirstOrThrow();
    expect(stored.guestTokenHash).toBe(sha256Hex(cookie.value));
    expect(stored.userId).toBeNull();

    // Same cookie, same cart.
    const again = await cart.get({ cookie: cookie.value });
    expect(items(again)).toEqual([["MUG-1", 2]]);
  });

  it("rejects writes without the CSRF header or from another origin (403)", async () => {
    const { id } = await createProduct("Mug", [{ sku: "MUG-1", stock: 10 }]);
    const noHeader = await request(app).post("/api/v1/cart/items").send({ variantId: id("MUG-1") });
    expect(noHeader.status).toBe(403);
    const foreign = await request(app)
      .post("/api/v1/cart/items")
      .set({ "X-Requested-With": "XMLHttpRequest", Origin: "https://evil.example" })
      .send({ variantId: id("MUG-1") });
    expect(foreign.status).toBe(403);
    expect(await container.prisma.cart.count()).toBe(0);
  });

  it("clears a cookie that matches no cart, and replaces it on the next write", async () => {
    const { id } = await createProduct("Mug", [{ sku: "MUG-1", stock: 10 }]);
    const stale = "A".repeat(43);
    expect(cartCookie(await cart.get({ cookie: stale }))).toBeNull();
    expect(cartCookie(await cart.get({ cookie: "not-a-token" }))).toBeNull();
    const res = await cart.add({ variantId: id("MUG-1") }, { cookie: stale });
    expect(cartCookie(res)!.value).not.toBe(stale);
  });
});

// --- CART-1 / CART-3 ---------------------------------------------------------------

describe("adding and changing items (CART-1, CART-3)", () => {
  it("sums repeated adds and limits the quantity to available stock with a warning", async () => {
    const { id } = await createProduct("Mug", [{ sku: "MUG-1", stock: 5 }]);
    const who = { auth: customerAuth };
    await cart.add({ variantId: id("MUG-1"), quantity: 3 }, who).expect(200);
    const res = await cart.add({ variantId: id("MUG-1"), quantity: 3 }, who);
    expect(res.status).toBe(200);
    expect(items(res)).toEqual([["MUG-1", 5]]);
    expect(res.body.warnings).toEqual([
      expect.objectContaining({ code: "QUANTITY_LIMITED", variantId: id("MUG-1"), requested: 6, quantity: 5 }),
    ]);
  });

  it("refuses sold-out (409), unknown (404) and not-for-sale (422) variants, and client prices (400)", async () => {
    const { id } = await createProduct("Tee", [
      { sku: "TEE-S", size: "S", stock: 0 },
      { sku: "TEE-M", size: "M", stock: 5 },
    ]);
    const who = { auth: customerAuth };
    const soldOut = await cart.add({ variantId: id("TEE-S") }, who);
    expect(soldOut.status).toBe(409);
    expect(soldOut.body.error).toMatchObject({ code: "INSUFFICIENT_STOCK", details: { items: [{ variantId: id("TEE-S"), requested: 1, available: 0 }] } });

    const unknown = await cart.add({ variantId: "00000000-0000-7000-8000-000000000000" }, who);
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe("VARIANT_NOT_FOUND");

    await request(app).patch(`/api/v1/admin/variants/${id("TEE-M")}`).set("Authorization", adminAuth).send({ isActive: false }).expect(200);
    const hidden = await cart.add({ variantId: id("TEE-M") }, who);
    expect(hidden.status).toBe(422);
    expect(hidden.body.error.code).toBe("VARIANT_UNAVAILABLE");

    const priced = await cart.add({ variantId: id("TEE-M"), priceCents: 1 }, who);
    expect(priced.status).toBe(400);
  });

  it("updates, removes (idempotently) and clears", async () => {
    const { id } = await createProduct("Tee", [
      { sku: "TEE-S", size: "S", stock: 4 },
      { sku: "TEE-M", size: "M", stock: 9 },
    ]);
    const who = { auth: customerAuth };
    await cart.add({ variantId: id("TEE-S") }, who).expect(200);
    await cart.add({ variantId: id("TEE-M") }, who).expect(200);

    const updated = await cart.update(id("TEE-S"), 10, who);
    expect(items(updated)).toEqual([["TEE-S", 4], ["TEE-M", 1]]);
    expect(updated.body.warnings[0]).toMatchObject({ code: "QUANTITY_LIMITED", requested: 10, quantity: 4 });

    const missing = await cart.update("00000000-0000-7000-8000-000000000000", 1, who);
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe("CART_ITEM_NOT_FOUND");

    expect(items(await cart.remove(id("TEE-S"), who))).toEqual([["TEE-M", 1]]);
    expect((await cart.remove(id("TEE-S"), who)).status).toBe(200);
    expect((await cart.clear(who)).body.cart.items).toEqual([]);
  });

  it(`holds at most ${MAX_CART_LINES} different items (422 CART_FULL)`, async () => {
    const product = await container.prisma.product.create({ data: { name: "Bulk", slug: "bulk", isActive: true } });
    await container.prisma.productVariant.createMany({
      data: Array.from({ length: MAX_CART_LINES + 1 }, (_, i) => ({
        productId: product.id,
        sku: `BULK-${i}`,
        optionSignature: `n=${i}`,
        priceCents: 100,
        stockOnHand: 10,
      })),
    });
    const variants = await container.prisma.productVariant.findMany({ where: { productId: product.id }, orderBy: { sku: "asc" } });
    const cartId = (await container.prisma.cart.create({ data: { userId: customerId } })).id;
    await container.prisma.cartItem.createMany({
      data: variants.slice(0, MAX_CART_LINES).map((v) => ({ cartId, variantId: v.id, quantity: 1 })),
    });
    const res = await cart.add({ variantId: variants[MAX_CART_LINES]!.id }, { auth: customerAuth });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("CART_FULL");
    // Adding to a line that is already there is still fine.
    expect((await cart.add({ variantId: variants[0]!.id }, { auth: customerAuth })).status).toBe(200);
  });
});

// --- CART-2 ---------------------------------------------------------------------------

describe("fresh prices and stock on every view (CART-2)", () => {
  it("shows the current price, flags lines that stock no longer covers, and unavailable items", async () => {
    const { productId, id } = await createProduct("Tee", [
      { sku: "TEE-S", size: "S", stock: 5, price: 1900 },
      { sku: "TEE-M", size: "M", stock: 5, price: 2100 },
    ]);
    const who = { auth: customerAuth };
    await cart.add({ variantId: id("TEE-S"), quantity: 4 }, who).expect(200);

    await request(app).patch(`/api/v1/admin/variants/${id("TEE-S")}`).set("Authorization", adminAuth).send({ priceCents: 1500 }).expect(200);
    await request(app)
      .post(`/api/v1/admin/inventory/variants/${id("TEE-S")}/adjustments`)
      .set("Authorization", adminAuth)
      .send({ delta: -3, reason: "ADJUSTMENT", note: "damaged" })
      .expect(201);

    const view = await cart.get(who);
    expect(view.body.cart.items[0]).toMatchObject({
      unitPriceCents: 1500,
      lineTotalCents: 6000,
      status: "INSUFFICIENT_STOCK",
      availableQuantity: 2,
    });
    expect(view.body.cart.canCheckout).toBe(false);

    await request(app).patch(`/api/v1/admin/products/${productId}`).set("Authorization", adminAuth).send({ isActive: false }).expect(200);
    const hidden = await cart.get(who);
    expect(hidden.body.cart.items[0].status).toBe("UNAVAILABLE");
    expect(hidden.body.cart.subtotalCents).toBe(0);
  });
});

// --- CART-4 -------------------------------------------------------------------------------

describe("merging the guest cart at sign-in (CART-4)", () => {
  it("merges on the first cart request with a token, limits to stock, deletes the guest cart and clears the cookie", async () => {
    const { id } = await createProduct("Tee", [
      { sku: "TEE-S", size: "S", stock: 2 },
      { sku: "TEE-M", size: "M", stock: 5 },
    ]);
    await cart.add({ variantId: id("TEE-S"), quantity: 1 }, { auth: customerAuth }).expect(200);
    const guest = await cart.add({ variantId: id("TEE-S"), quantity: 2 });
    const token = cartCookie(guest)!.value;
    await cart.add({ variantId: id("TEE-M"), quantity: 1 }, { cookie: token }).expect(200);

    const merged = await cart.get({ auth: customerAuth, cookie: token });
    expect(merged.status).toBe(200);
    expect(items(merged)).toEqual([["TEE-S", 2], ["TEE-M", 1]]);
    expect(merged.body.warnings).toEqual([expect.objectContaining({ code: "QUANTITY_LIMITED", variantId: id("TEE-S"), requested: 3, quantity: 2 })]);
    expect(cartCookie(merged)).toBeNull();
    expect(await container.prisma.cart.count({ where: { userId: null } })).toBe(0);

    // A replay of the old cookie changes nothing.
    const replay = await cart.get({ auth: customerAuth, cookie: token });
    expect(items(replay)).toEqual([["TEE-S", 2], ["TEE-M", 1]]);
    expect(replay.body.warnings).toEqual([]);
  });

  it("concurrent requests right after sign-in merge exactly once", async () => {
    const { id } = await createProduct("Mug", [{ sku: "MUG-1", stock: 50 }]);
    const token = cartCookie(await cart.add({ variantId: id("MUG-1"), quantity: 3 }))!.value;
    const results = await Promise.all(Array.from({ length: 8 }, () => cart.get({ auth: customerAuth, cookie: token })));
    expect(results.map((r) => r.status)).toEqual(Array(8).fill(200));
    expect(items(await cart.get({ auth: customerAuth }))).toEqual([["MUG-1", 3]]);
  });
});

// --- concurrency and cleanup ----------------------------------------------------------------

describe("concurrency", () => {
  it("parallel adds from a new customer create one cart and lose no update", async () => {
    const { id } = await createProduct("Mug", [{ sku: "MUG-1", stock: 50 }]);
    const results = await Promise.all(Array.from({ length: 10 }, () => cart.add({ variantId: id("MUG-1"), quantity: 1 }, { auth: customerAuth })));
    expect(results.map((r) => r.status)).toEqual(Array(10).fill(200));
    expect(await container.prisma.cart.count()).toBe(1);
    expect(items(await cart.get({ auth: customerAuth }))).toEqual([["MUG-1", 10]]);
  });
});

describe("cleanup-guest-carts (CART-5)", () => {
  it("deletes guest carts untouched for 30 days and keeps the rest", async () => {
    const old = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
    await container.prisma.cart.create({ data: { guestTokenHash: sha256Hex("old"), updatedAt: old } });
    await container.prisma.cart.create({ data: { guestTokenHash: sha256Hex("fresh") } });
    await container.prisma.cart.create({ data: { userId: customerId, updatedAt: old } });

    const deleted = await deleteAbandonedGuestCarts(new PrismaCartRepository(container.prisma), new Date());
    expect(deleted).toBe(1);
    const left = await container.prisma.cart.findMany({ select: { guestTokenHash: true, userId: true } });
    expect(left).toHaveLength(2);
    expect(left.some((c) => c.guestTokenHash === sha256Hex("old"))).toBe(false);
  });
});
