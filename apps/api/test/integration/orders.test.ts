import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeClock } from "../../src/common/time/clock.js";
import { loadEnv } from "../../src/config/env.js";
import { buildContainer, type Container } from "../../src/container.js";
import { expireReservations } from "../../src/jobs/expire-reservations.job.js";
import { PrismaOrderRepository } from "../../src/modules/orders/index.js";
import { silentLogger } from "../support/fakes.js";
import { TEST_DATABASE_URL, TEST_REDIS_URL } from "../support/test-env.js";
import { baseTestEnv, TEST_APP_ORIGIN } from "../support/test-keys.js";

/** Checkout, guest access, cancel, expiry, admin and the state machine against real Postgres. */
const clock = new FakeClock(new Date());
let container: Container;
let app: Express;
let admin: { id: string; auth: string };
let customer: { id: string; auth: string };
let other: { id: string; auth: string };

beforeAll(async () => {
  container = buildContainer(
    loadEnv({
      ...baseTestEnv,
      DATABASE_URL: TEST_DATABASE_URL,
      REDIS_URL: TEST_REDIS_URL,
      RATE_LIMIT_GLOBAL_MAX: "100000",
      RATE_LIMIT_CART_MAX: "100000",
      RATE_LIMIT_CHECKOUT_MAX: "100000",
      RATE_LIMIT_CHECKOUT_IP_MAX: "100000",
      SHIPPING_FLAT_CENTS: "500",
      TAX_RATE_BPS: "825",
    }),
    silentLogger,
    { clock },
  );
  await container.connect();
  app = container.createHttpApp();
});

async function resetData() {
  await container.prisma.$executeRaw`TRUNCATE idempotency_keys, order_status_history, order_items, orders, carts, inventory_movements, product_variants, products, categories CASCADE`;
  await container.prisma.user.deleteMany();
}

afterAll(async () => {
  await resetData();
  await container.dispose();
});

async function makeUser(email: string, role: "ADMIN" | "CUSTOMER") {
  const u = await container.prisma.user.create({ data: { email, name: email, passwordHash: "x", role } });
  return { id: u.id, auth: `Bearer ${await container.accessTokens.sign({ id: u.id, role })}` };
}

/** Moves the fake clock forward and re-signs the access tokens (they expire after 15 minutes of clock time). */
async function advance(ms: number) {
  clock.set(new Date(clock.now().getTime() + ms));
  admin.auth = `Bearer ${await container.accessTokens.sign({ id: admin.id, role: "ADMIN" })}`;
  customer.auth = `Bearer ${await container.accessTokens.sign({ id: customer.id, role: "CUSTOMER" })}`;
  other.auth = `Bearer ${await container.accessTokens.sign({ id: other.id, role: "CUSTOMER" })}`;
}

beforeEach(async () => {
  clock.set(new Date());
  await resetData();
  await container.redis.flushdb();
  admin = await makeUser("admin@example.com", "ADMIN");
  customer = await makeUser("cust@example.com", "CUSTOMER");
  other = await makeUser("other@example.com", "CUSTOMER");
});

// --- helpers -------------------------------------------------------------------

const SAME_ORIGIN = { "X-Requested-With": "XMLHttpRequest", Origin: TEST_APP_ORIGIN };
const ADDRESS = { name: "Ada Lovelace", line1: "1 Main St", city: "Springfield", postalCode: "12345", country: "US" };
let keySeq = 0;
const newKey = () => `test-key-${Date.now()}-${keySeq++}`;

type Who = { auth?: string; cart?: string; access?: string };
function as(req: request.Test, who: Who = {}) {
  if (who.auth) req.set("Authorization", who.auth);
  const cookies = [who.cart ? `cart_token=${who.cart}` : "", who.access ? `order_access=${who.access}` : ""].filter(Boolean);
  if (cookies.length) req.set("Cookie", cookies.join("; "));
  return req;
}

function setCookie(res: request.Response, name: string) {
  const raw = ([] as string[]).concat(res.headers["set-cookie"] ?? []).find((c) => c.startsWith(`${name}=`));
  return raw ? { value: raw.slice(name.length + 1, raw.indexOf(";")), raw } : undefined;
}

async function createProduct(name: string, variants: Array<{ sku: string; size?: string; stock: number; price: number }>) {
  const withOptions = variants.some((v) => v.size);
  const res = await request(app)
    .post("/api/v1/admin/products")
    .set("Authorization", admin.auth)
    .send({
      name,
      ...(withOptions ? { options: [{ name: "Size", values: variants.map((v) => v.size) }] } : {}),
      variants: variants.map((v) => ({ sku: v.sku, ...(v.size ? { options: { Size: v.size } } : {}), priceCents: v.price, initialStock: v.stock })),
    });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const product = res.body.product as { id: string; variants: Array<{ id: string; sku: string }> };
  const bySku = Object.fromEntries(product.variants.map((v) => [v.sku, v.id]));
  return { productId: product.id, id: (sku: string) => bySku[sku]! };
}

async function addToCart(variantId: string, quantity: number, who: Who = {}) {
  const res = await as(request(app).post("/api/v1/cart/items").set(SAME_ORIGIN).send({ variantId, quantity }), who);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return setCookie(res, "cart_token")?.value ?? who.cart;
}

function checkout(body: object, who: Who = {}, key: string | null = newKey()) {
  const req = request(app).post("/api/v1/checkout").set(SAME_ORIGIN).send(body);
  if (key) req.set("Idempotency-Key", key);
  return as(req, who);
}

const stockOf = (variantId: string) =>
  container.prisma.productVariant.findUniqueOrThrow({ where: { id: variantId }, select: { stockOnHand: true, stockReserved: true } });

const orderIdOf = async (orderNumber: string) =>
  (await container.prisma.order.findUniqueOrThrow({ where: { orderNumber }, select: { id: true } })).id;

// --- checkout ----------------------------------------------------------------------

describe("guest checkout (ORD-1, ORD-7)", () => {
  it("creates the order, reserves stock, snapshots lines, empties the cart and sets a scoped access cookie", async () => {
    const { id } = await createProduct("Tee", [
      { sku: "TEE-S", size: "S", stock: 10, price: 1999 },
      { sku: "TEE-M", size: "M", stock: 10, price: 2199 },
    ]);
    const cart = await addToCart(id("TEE-S"), 2);
    await addToCart(id("TEE-M"), 1, { cart });

    const res = await checkout({ email: "Guest@Example.com", shippingAddress: ADDRESS, phone: "+1 555 0100" }, { cart });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const order = res.body.order;
    expect(res.headers.location).toBe(`/api/v1/orders/${order.orderNumber}`);
    expect(order).toMatchObject({
      status: "PENDING_PAYMENT",
      email: "guest@example.com",
      isGuest: true,
      currency: "USD",
      subtotalCents: 6197, // 2 × 1999 + 2199
      shippingCents: 500,
      taxCents: 511, // 6197 × 8.25% = 511.25
      totalCents: 7208,
      shippingAddress: { ...ADDRESS, line2: null, region: null },
      phone: "+1 555 0100",
    });
    expect(order.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sku: "TEE-S", variantLabel: "S", unitPriceCents: 1999, quantity: 2, lineTotalCents: 3998 }),
        expect.objectContaining({ sku: "TEE-M", variantLabel: "M", unitPriceCents: 2199, quantity: 1 }),
      ]),
    );
    expect(new Date(order.reservationExpiresAt).getTime()).toBe(clock.now().getTime() + 15 * 60_000);
    expect(order.timeline).toEqual([expect.objectContaining({ status: "PENDING_PAYMENT" })]);

    const cookie = setCookie(res, "order_access")!;
    expect(cookie.raw).toContain(`Path=/api/v1/orders/${order.orderNumber}`);
    expect(cookie.raw).toMatch(/HttpOnly/);
    expect(cookie.raw).toMatch(/Secure/);
    expect(cookie.raw).toMatch(/SameSite=Lax/);

    expect(await stockOf(id("TEE-S"))).toEqual({ stockOnHand: 10, stockReserved: 2 });
    const cartView = await as(request(app).get("/api/v1/cart"), { cart });
    expect(cartView.body.cart.items).toEqual([]);

    // Only the secret's holder sees the order; the stored value is a hash.
    expect((await as(request(app).get(`/api/v1/orders/${order.orderNumber}`), { access: cookie.value })).status).toBe(200);
    expect((await request(app).get(`/api/v1/orders/${order.orderNumber}`)).status).toBe(404);
    expect((await as(request(app).get(`/api/v1/orders/${order.orderNumber}`), { auth: customer.auth })).status).toBe(404);
    const stored = await container.prisma.order.findUniqueOrThrow({ where: { orderNumber: order.orderNumber } });
    expect(stored.guestAccessTokenHash).not.toBe(cookie.value);
    expect(stored.guestAccessTokenHash).toHaveLength(64);
  });

  it("needs an email, a cart, and an Idempotency-Key", async () => {
    const { id } = await createProduct("Mug", [{ sku: "MUG", stock: 5, price: 1000 }]);
    const cart = await addToCart(id("MUG"), 1);
    const noEmail = await checkout({ shippingAddress: ADDRESS }, { cart });
    expect(noEmail.status).toBe(400);
    expect(noEmail.body.error.details[0]).toMatchObject({ path: "email" });
    expect((await checkout({ email: "g@example.com", shippingAddress: ADDRESS })).body.error.code).toBe("CART_EMPTY");
    const noKey = await checkout({ email: "g@example.com", shippingAddress: ADDRESS }, { cart }, null);
    expect(noKey.status).toBe(400);
    expect(noKey.body.error.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
    const noCsrf = await as(request(app).post("/api/v1/checkout").set("Idempotency-Key", newKey()).send({}), { cart });
    expect(noCsrf.status).toBe(403);
    expect(await container.prisma.order.count()).toBe(0);
  });
});

describe("customer checkout and order history (ORD-1, ORD-3)", () => {
  it("uses the account email, lists only the customer's own orders, and hides them from others", async () => {
    const { id } = await createProduct("Mug", [{ sku: "MUG", stock: 5, price: 1000 }]);
    await addToCart(id("MUG"), 1, { auth: customer.auth });
    const res = await checkout({ email: "ignored@example.com", shippingAddress: ADDRESS }, { auth: customer.auth });
    expect(res.status).toBe(201);
    expect(res.body.order).toMatchObject({ email: "cust@example.com", isGuest: false });
    expect(setCookie(res, "order_access")).toBeUndefined();

    const list = await as(request(app).get("/api/v1/orders"), { auth: customer.auth });
    expect(list.body).toMatchObject({ page: 1, limit: 20, hasMore: false });
    expect(list.body.items).toEqual([
      expect.objectContaining({ orderNumber: res.body.order.orderNumber, status: "PENDING_PAYMENT", totalCents: 1000 + 500 + 83, itemCount: 1 }),
    ]);
    expect((await as(request(app).get("/api/v1/orders"), { auth: other.auth })).body.items).toEqual([]);
    expect((await as(request(app).get(`/api/v1/orders/${res.body.order.orderNumber}`), { auth: other.auth })).status).toBe(404);
    expect((await request(app).get("/api/v1/orders")).status).toBe(401);
  });

  it("keeps the snapshot when the catalog changes later", async () => {
    const { productId, id } = await createProduct("Mug", [{ sku: "MUG", stock: 5, price: 1000 }]);
    await addToCart(id("MUG"), 1, { auth: customer.auth });
    const { orderNumber } = (await checkout({ shippingAddress: ADDRESS }, { auth: customer.auth })).body.order;
    await request(app).patch(`/api/v1/admin/products/${productId}`).set("Authorization", admin.auth).send({ name: "Renamed Mug" }).expect(200);
    await request(app).patch(`/api/v1/admin/variants/${id("MUG")}`).set("Authorization", admin.auth).send({ priceCents: 9999 }).expect(200);
    const order = (await as(request(app).get(`/api/v1/orders/${orderNumber}`), { auth: customer.auth })).body.order;
    expect(order.items[0]).toMatchObject({ productName: "Mug", unitPriceCents: 1000 });
  });
});

describe("checkout failures roll everything back", () => {
  it("not enough stock: 409, no order, cart kept, nothing reserved; the same key works after fixing the cart", async () => {
    const { id } = await createProduct("Mug", [{ sku: "MUG", stock: 3, price: 1000 }]);
    await addToCart(id("MUG"), 3, { auth: customer.auth });
    await request(app)
      .post(`/api/v1/admin/inventory/variants/${id("MUG")}/adjustments`)
      .set("Authorization", admin.auth)
      .send({ delta: -2, reason: "ADJUSTMENT", note: "broken" })
      .expect(201);

    const key = newKey();
    const res = await checkout({ shippingAddress: ADDRESS }, { auth: customer.auth }, key);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: "INSUFFICIENT_STOCK", details: { items: [{ variantId: id("MUG"), requested: 3, available: 1 }] } });
    expect(await container.prisma.order.count()).toBe(0);
    expect(await stockOf(id("MUG"))).toEqual({ stockOnHand: 1, stockReserved: 0 });

    await as(request(app).patch(`/api/v1/cart/items/${id("MUG")}`).set(SAME_ORIGIN).send({ quantity: 1 }), { auth: customer.auth }).expect(200);
    expect((await checkout({ shippingAddress: ADDRESS }, { auth: customer.auth }, key)).status).toBe(201);
  });

  it("price changed since the buyer looked: 409 PRICE_CHANGED and nothing reserved", async () => {
    const { id } = await createProduct("Mug", [{ sku: "MUG", stock: 3, price: 1000 }]);
    await addToCart(id("MUG"), 1, { auth: customer.auth });
    const res = await checkout({ shippingAddress: ADDRESS, expectedTotalCents: 1500 }, { auth: customer.auth });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: "PRICE_CHANGED", details: { expectedTotalCents: 1500, totalCents: 1583 } });
    expect((await stockOf(id("MUG"))).stockReserved).toBe(0);
    expect((await checkout({ shippingAddress: ADDRESS, expectedTotalCents: 1583 }, { auth: customer.auth })).status).toBe(201);
  });
});

describe("idempotency (ORD-5)", () => {
  it("a retry with the same key returns the same order and reserves nothing more", async () => {
    const { id } = await createProduct("Mug", [{ sku: "MUG", stock: 5, price: 1000 }]);
    await addToCart(id("MUG"), 2, { auth: customer.auth });
    const key = newKey();
    const first = await checkout({ shippingAddress: ADDRESS }, { auth: customer.auth }, key);
    const second = await checkout({ shippingAddress: ADDRESS }, { auth: customer.auth }, key);
    expect(second.status).toBe(201);
    expect(second.headers["idempotent-replayed"]).toBe("true");
    expect(second.body.order.orderNumber).toBe(first.body.order.orderNumber);
    expect(await container.prisma.order.count()).toBe(1);
    expect((await stockOf(id("MUG"))).stockReserved).toBe(2);

    const reused = await checkout({ shippingAddress: { ...ADDRESS, city: "Shelbyville" } }, { auth: customer.auth }, key);
    expect(reused.status).toBe(422);
    expect(reused.body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
  });

  it("five simultaneous submits with one key create exactly one order", async () => {
    const { id } = await createProduct("Mug", [{ sku: "MUG", stock: 50, price: 1000 }]);
    await addToCart(id("MUG"), 1, { auth: customer.auth });
    const key = newKey();
    const results = await Promise.all(Array.from({ length: 5 }, () => checkout({ shippingAddress: ADDRESS }, { auth: customer.auth }, key)));
    for (const r of results) expect([201, 409]).toContain(r.status);
    for (const r of results.filter((x) => x.status === 409)) expect(r.body.error.code).toBe("REQUEST_IN_PROGRESS");
    expect(await container.prisma.order.count()).toBe(1);
    expect((await stockOf(id("MUG"))).stockReserved).toBe(1);
  });

  it("a guest's retry gets a fresh access cookie and the old secret stops working", async () => {
    const { id } = await createProduct("Mug", [{ sku: "MUG", stock: 5, price: 1000 }]);
    const cart = await addToCart(id("MUG"), 1);
    const key = newKey();
    const body = { email: "g@example.com", shippingAddress: ADDRESS };
    const first = await checkout(body, { cart }, key);
    const second = await checkout(body, { cart }, key);
    const n = first.body.order.orderNumber;
    const oldSecret = setCookie(first, "order_access")!.value;
    const newSecret = setCookie(second, "order_access")!.value;
    expect(newSecret).not.toBe(oldSecret);
    expect((await as(request(app).get(`/api/v1/orders/${n}`), { access: oldSecret })).status).toBe(404);
    expect((await as(request(app).get(`/api/v1/orders/${n}`), { access: newSecret })).status).toBe(200);
  });
});

describe("no overselling through checkout (INV-3)", () => {
  it("10 guests racing for 3 units: exactly 3 orders", async () => {
    const { id } = await createProduct("Last", [{ sku: "LAST", stock: 3, price: 1000 }]);
    const carts = await Promise.all(Array.from({ length: 10 }, () => addToCart(id("LAST"), 1)));
    const results = await Promise.all(carts.map((cart) => checkout({ email: "g@example.com", shippingAddress: ADDRESS }, { cart })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(3);
    for (const r of results.filter((x) => x.status !== 201)) expect(r.body.error.code).toBe("INSUFFICIENT_STOCK");
    expect(await stockOf(id("LAST"))).toEqual({ stockOnHand: 3, stockReserved: 3 });
    expect(await container.prisma.order.count()).toBe(3);
  });
});

// --- cancel, expiry and the state machine ---------------------------------------------

async function placeCustomerOrder(qty = 2, stock = 5) {
  const p = await createProduct(`Mug ${keySeq}`, [{ sku: `MUG-${keySeq}`, stock, price: 1000 }]);
  const variantId = p.id(`MUG-${keySeq}`);
  await addToCart(variantId, qty, { auth: customer.auth });
  const res = await checkout({ shippingAddress: ADDRESS }, { auth: customer.auth });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { orderNumber: res.body.order.orderNumber as string, variantId, orderId: await orderIdOf(res.body.order.orderNumber) };
}

describe("cancel (ORD-3)", () => {
  it("cancels an unpaid order and releases its stock; a second cancel is a 409", async () => {
    const { orderNumber, variantId } = await placeCustomerOrder(2);
    const cancel = () => as(request(app).post(`/api/v1/orders/${orderNumber}/cancel`).set(SAME_ORIGIN), { auth: customer.auth });
    const res = await cancel();
    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({ status: "CANCELLED", reservationExpiresAt: null });
    expect(res.body.order.timeline.map((t: { status: string }) => t.status)).toEqual(["PENDING_PAYMENT", "CANCELLED"]);
    expect(await stockOf(variantId)).toEqual({ stockOnHand: 5, stockReserved: 0 });

    const again = await cancel();
    expect(again.status).toBe(409);
    expect(again.body.error).toMatchObject({ code: "INVALID_STATE_TRANSITION", details: { from: "CANCELLED", to: "CANCELLED" } });
    expect((await as(request(app).post(`/api/v1/orders/${orderNumber}/cancel`).set(SAME_ORIGIN), { auth: other.auth })).status).toBe(404);
  });
});

describe("reservation expiry job (ORD-6)", () => {
  it("expires only unpaid orders past their reservation, and releases their stock", async () => {
    const old = await placeCustomerOrder(2);
    await advance(10 * 60_000);
    const fresh = await placeCustomerOrder(1);
    const capturing = await placeCustomerOrder(1);
    expect(await container.orderLifecycle.startCapture(capturing.orderId, { actor: "CUSTOMER" })).toBe(true);

    await advance(6 * 60_000); // old: 16 min, fresh & capturing: 6 min
    const repo = new PrismaOrderRepository(container.prisma);
    expect(await expireReservations(repo, container.orderLifecycle, clock)).toBe(1);
    expect((await container.prisma.order.findUniqueOrThrow({ where: { id: old.orderId } })).status).toBe("EXPIRED");
    expect(await stockOf(old.variantId)).toEqual({ stockOnHand: 5, stockReserved: 0 });
    expect((await container.prisma.order.findUniqueOrThrow({ where: { id: fresh.orderId } })).status).toBe("PENDING_PAYMENT");

    await advance(60 * 60_000); // an hour later
    expect(await expireReservations(repo, container.orderLifecycle, clock)).toBe(1); // fresh only
    expect((await container.prisma.order.findUniqueOrThrow({ where: { id: capturing.orderId } })).status).toBe("CAPTURING");
    expect((await stockOf(capturing.variantId)).stockReserved).toBe(1); // still held while capturing
  });

  it("cancel racing expiry: exactly one wins and the stock is released once", async () => {
    for (let round = 0; round < 5; round++) {
      const { orderId, variantId } = await placeCustomerOrder(1);
      await advance(16 * 60_000);
      const [cancelled, expired] = await Promise.allSettled([
        container.orderLifecycle.cancel(orderId, { actor: "CUSTOMER" }),
        container.orderLifecycle.expire(orderId),
      ]);
      const cancelWon = cancelled.status === "fulfilled";
      const expireWon = expired.status === "fulfilled" && expired.value === true;
      expect(cancelWon !== expireWon).toBe(true);
      expect((await stockOf(variantId)).stockReserved).toBe(0);
    }
  });
});

describe("payment port used by Module 6 (ORD-2)", () => {
  it("capture → paid commits the sale; admin fulfils and delivers; delivered cannot be refunded", async () => {
    const { orderId, orderNumber, variantId } = await placeCustomerOrder(2);
    const lc = container.orderLifecycle;
    expect(await lc.startCapture(orderId, { actor: "CUSTOMER" })).toBe(true);
    expect(await lc.startCapture(orderId, { actor: "CUSTOMER" })).toBe(false); // already capturing
    await container.prisma.$transaction((tx) => lc.markPaid(orderId, "capture COMPLETED", tx));
    expect(await stockOf(variantId)).toEqual({ stockOnHand: 3, stockReserved: 0 });
    const sale = await container.prisma.inventoryMovement.findFirstOrThrow({ where: { variantId, reason: "SALE" } });
    expect(sale).toMatchObject({ delta: -2, orderId });

    const setStatus = (status: string) =>
      request(app).post(`/api/v1/admin/orders/${orderNumber}/status`).set("Authorization", admin.auth).send({ status, note: "UPS 1Z999" });
    expect((await setStatus("DELIVERED")).body.error.code).toBe("INVALID_STATE_TRANSITION"); // must ship first
    const shipped = await setStatus("FULFILLED");
    expect(shipped.status).toBe(200);
    expect(shipped.body.order).toMatchObject({ status: "FULFILLED" });
    expect(shipped.body.order.history.at(-1)).toMatchObject({ fromStatus: "PAID", toStatus: "FULFILLED", actor: "ADMIN", actorUserId: admin.id, note: "UPS 1Z999" });
    expect((await setStatus("DELIVERED")).body.order.status).toBe("DELIVERED");
    await expect(container.prisma.$transaction((tx) => lc.markRefunded(orderId, admin.id, "too late", tx))).rejects.toMatchObject({
      code: "INVALID_STATE_TRANSITION",
    });
  });

  it("capture is refused once the reservation has ended; a declined capture can be retried", async () => {
    const lc = container.orderLifecycle;
    const late = await placeCustomerOrder(1);
    await advance(16 * 60_000);
    expect(await lc.startCapture(late.orderId, { actor: "CUSTOMER" })).toBe(false);

    const { orderId } = await placeCustomerOrder(1);
    expect(await lc.startCapture(orderId, { actor: "CUSTOMER" })).toBe(true);
    await container.prisma.$transaction((tx) => lc.revertCapture(orderId, "INSTRUMENT_DECLINED", tx));
    expect(await lc.startCapture(orderId, { actor: "CUSTOMER" })).toBe(true);
  });

  it("refund restocks; an order flagged for review cannot be fulfilled", async () => {
    const lc = container.orderLifecycle;
    const { orderId, orderNumber, variantId } = await placeCustomerOrder(2);
    await lc.startCapture(orderId, { actor: "CUSTOMER" });
    await container.prisma.$transaction(async (tx) => {
      await lc.markPaid(orderId, "capture COMPLETED", tx);
      await lc.flagForReview(orderId, "captured 10.00 USD, expected 25.83 USD", tx);
    });
    const res = await request(app).post(`/api/v1/admin/orders/${orderNumber}/status`).set("Authorization", admin.auth).send({ status: "FULFILLED" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("ORDER_NEEDS_REVIEW");

    await container.prisma.$transaction((tx) => lc.markRefunded(orderId, admin.id, "refund", tx));
    expect(await stockOf(variantId)).toEqual({ stockOnHand: 5, stockReserved: 0 });
  });
});

// --- admin and guest lookup --------------------------------------------------------------------

describe("admin orders (ORD-4)", () => {
  it("lists and filters, shows full detail, and refuses non-admins and system-only statuses", async () => {
    const a = await placeCustomerOrder(1);
    const b = await placeCustomerOrder(1);
    await as(request(app).post(`/api/v1/orders/${b.orderNumber}/cancel`).set(SAME_ORIGIN), { auth: customer.auth }).expect(200);

    const all = await request(app).get("/api/v1/admin/orders").set("Authorization", admin.auth);
    expect(all.status).toBe(200);
    expect(all.headers["cache-control"]).toBe("no-store");
    expect(all.body.items).toHaveLength(2);
    const pending = await request(app).get("/api/v1/admin/orders?status=PENDING_PAYMENT&email=cust@example.com").set("Authorization", admin.auth);
    expect(pending.body.items.map((o: { orderNumber: string }) => o.orderNumber)).toEqual([a.orderNumber]);

    const detail = await request(app).get(`/api/v1/admin/orders/${b.orderNumber}`).set("Authorization", admin.auth);
    expect(detail.body.order).toMatchObject({ id: b.orderId, userId: customer.id, needsReview: false });
    expect(detail.body.order.history.map((h: { actor: string }) => h.actor)).toEqual(["CUSTOMER", "CUSTOMER"]);

    expect((await request(app).post(`/api/v1/admin/orders/${a.orderNumber}/status`).set("Authorization", admin.auth).send({ status: "PAID" })).status).toBe(400);
    expect((await request(app).get("/api/v1/admin/orders").set("Authorization", customer.auth)).status).toBe(403);

    const cancelled = await request(app).post(`/api/v1/admin/orders/${a.orderNumber}/status`).set("Authorization", admin.auth).send({ status: "CANCELLED", note: "fraud check" });
    expect(cancelled.body.order).toMatchObject({ status: "CANCELLED" });
    expect((await stockOf(a.variantId)).stockReserved).toBe(0);
  });
});

describe("guest order lookup (ORD-7)", () => {
  it("returns status only for number + email, 404 for a wrong email, and is rate limited", async () => {
    const { orderNumber } = await placeCustomerOrder(1);
    const lookup = (body: object) => request(app).post("/api/v1/orders/lookup").send(body);
    const ok = await lookup({ orderNumber: orderNumber.toLowerCase(), email: "CUST@example.com" });
    expect(ok.status).toBe(200);
    expect(Object.keys(ok.body.order).sort()).toEqual(["createdAt", "orderNumber", "status", "updatedAt"]);
    expect(ok.body.order.status).toBe("PENDING_PAYMENT");

    const wrong = await lookup({ orderNumber, email: "someone@example.com" });
    expect(wrong.status).toBe(404);
    expect(wrong.body.error.code).toBe("ORDER_NOT_FOUND");
    for (let i = 0; i < 3; i++) await lookup({ orderNumber, email: "x@example.com" });
    expect((await lookup({ orderNumber, email: "cust@example.com" })).status).toBe(429); // 6th in the window
  });
});
