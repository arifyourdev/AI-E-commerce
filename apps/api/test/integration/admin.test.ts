import { createHash, randomUUID } from "node:crypto";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeClock } from "../../src/common/time/clock.js";
import { loadEnv } from "../../src/config/env.js";
import { buildContainer, type Container } from "../../src/container.js";
import { generateOrderNumber, type OrderStatus } from "../../src/modules/orders/index.js";
import { silentLogger } from "../support/fakes.js";
import { TEST_DATABASE_URL, TEST_REDIS_URL } from "../support/test-env.js";
import { baseTestEnv, TEST_APP_ORIGIN } from "../support/test-keys.js";

/** Module 7 admin API against real Postgres and Redis: dashboard KPIs, top products, users and roles. */

// 12:00 UTC on 15 June = 08:00 in New York (EDT, UTC-4), so the store's "today" began at 04:00 UTC.
const NOW = new Date("2026-06-15T12:00:00.000Z");
const TZ = "America/New_York";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

const clock = new FakeClock(NOW);
let container: Container;
let app: Express;
type Who = { id: string; auth: string };
let admin: Who;
let customer: Who;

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
      STORE_TIMEZONE: TZ,
    }),
    silentLogger,
    { clock },
  );
  await container.connect();
  app = container.createHttpApp();
});

async function resetData() {
  await container.prisma.$executeRaw`TRUNCATE audit_log, refresh_tokens, idempotency_keys, order_status_history, order_items, orders, carts, inventory_movements, product_variants, products, categories CASCADE`;
  await container.prisma.user.deleteMany();
}

afterAll(async () => {
  await resetData();
  await container.redis.flushdb();
  await container.dispose();
});

async function makeUser(email: string, role: "ADMIN" | "CUSTOMER", name = email): Promise<Who> {
  const u = await container.prisma.user.create({ data: { email, name, passwordHash: "x", role } });
  return { id: u.id, auth: `Bearer ${await container.accessTokens.sign({ id: u.id, role })}` };
}

beforeEach(async () => {
  clock.set(NOW);
  await resetData();
  await container.redis.flushdb();
  admin = await makeUser("admin@example.com", "ADMIN");
  customer = await makeUser("cust@example.com", "CUSTOMER");
});

// --- helpers -------------------------------------------------------------------

const get = (path: string, who: Who = admin) => request(app).get(`/api/v1/admin${path}`).set("Authorization", who.auth);

async function createProduct(name: string, skus: string[], stock = 100) {
  const res = await request(app)
    .post("/api/v1/admin/products")
    .set("Authorization", admin.auth)
    .send({
      name,
      options: [{ name: "Size", values: skus }],
      variants: skus.map((sku) => ({ sku: `${name.toUpperCase()}-${sku}`, options: { Size: sku }, priceCents: 1000, initialStock: stock })),
    });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const p = res.body.product as { id: string; slug: string; variants: Array<{ id: string; sku: string }> };
  return { productId: p.id, slug: p.slug, variant: (sku: string) => p.variants.find((v) => v.sku === `${name.toUpperCase()}-${sku}`)!.id };
}

type Line = { productId: string; variantId: string; quantity: number; unitPriceCents: number };

/**
 * Inserts an order row directly, so its status and paid_at can be set exactly.
 * (The real paid path, checkout -> startCapture -> markPaid, is covered by its own test below.)
 */
async function insertOrder(status: OrderStatus, paidAt: Date | null, lines: Line[], extra: { needsReview?: boolean } = {}) {
  const subtotal = lines.reduce((s, l) => s + l.quantity * l.unitPriceCents, 0);
  return container.prisma.order.create({
    data: {
      orderNumber: generateOrderNumber(),
      userId: customer.id,
      email: "cust@example.com",
      status,
      subtotalCents: subtotal,
      shippingCents: 500,
      taxCents: 0,
      totalCents: subtotal + 500,
      shipName: "Ada",
      shipLine1: "1 Main St",
      shipCity: "Springfield",
      shipPostalCode: "12345",
      shipCountry: "US",
      reservationExpiresAt: ago(-15 * 60_000),
      paidAt,
      ...(extra.needsReview ? { needsReview: true, reviewReason: "amount mismatch" } : {}),
      items: {
        create: lines.map((l, i) => ({
          productId: l.productId,
          variantId: l.variantId,
          productName: "x",
          sku: `SKU-${i}`,
          unitPriceCents: l.unitPriceCents,
          quantity: l.quantity,
          lineTotalCents: l.unitPriceCents * l.quantity,
        })),
      },
    },
  });
}

// --- access --------------------------------------------------------------------

describe("access control", () => {
  it.each([
    ["GET", "/dashboard/kpis"],
    ["GET", "/dashboard/top-products"],
    ["GET", "/users"],
    ["PATCH", `/users/${randomUUID()}/role`],
  ])("%s %s: 401 without a token, 403 for a customer", async (method, path) => {
    const call = (auth?: string) => {
      const req = method === "GET" ? request(app).get(`/api/v1/admin${path}`) : request(app).patch(`/api/v1/admin${path}`).send({ role: "ADMIN" });
      return auth ? req.set("Authorization", auth) : req;
    };
    expect((await call()).status).toBe(401);
    expect((await call(customer.auth)).body.error.code).toBe("FORBIDDEN");
  });

  it("admin responses are never cached by the browser", async () => {
    const res = await get("/dashboard/kpis");
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
  });
});

// --- dashboard -----------------------------------------------------------------

describe("GET /admin/dashboard/kpis (ADM-1)", () => {
  it("revenue windows: store-local today, rolling 7 and 30 days; only PAID/FULFILLED/DELIVERED count", async () => {
    const { productId, variant } = await createProduct("Tee", ["S"]);
    const line = (cents: number): Line[] => [{ productId, variantId: variant("S"), quantity: 1, unitPriceCents: cents }];
    // totals are price + 500 shipping
    await insertOrder("PAID", ago(7 * HOUR), line(1000)); //        05:00Z = 01:00 NY today      -> today, 7d, 30d
    await insertOrder("DELIVERED", ago(9 * HOUR), line(2000)); //   03:00Z = 23:00 NY yesterday  -> 7d, 30d
    await insertOrder("FULFILLED", ago(6 * DAY), line(3000)); //                                 -> 7d, 30d
    await insertOrder("PAID", ago(8 * DAY), line(4000)); //                                      -> 30d
    await insertOrder("PAID", ago(31 * DAY), line(5000)); //                                     -> none
    await insertOrder("REFUNDED", ago(1 * HOUR), line(6000)); //   refunded                      -> none
    await insertOrder("CANCELLED", null, line(7000));
    await insertOrder("PENDING_PAYMENT", null, line(8000));

    const res = await get("/dashboard/kpis");
    expect(res.status).toBe(200);
    const k = res.body.kpis;
    expect(k.timezone).toBe(TZ);
    expect(k.generatedAt).toBe(NOW.toISOString());
    expect(k.revenue).toEqual({
      today: { orderCount: 1, revenueCents: 1500 },
      last7Days: { orderCount: 3, revenueCents: 1500 + 2500 + 3500 },
      last30Days: { orderCount: 4, revenueCents: 1500 + 2500 + 3500 + 4500 },
    });
    expect(k.averageOrderValueCents).toBe(3000); // 12000 / 4
    expect(k.ordersByStatus).toEqual({
      PENDING_PAYMENT: 1, CAPTURING: 0, PAID: 3, FULFILLED: 1, DELIVERED: 1, CANCELLED: 1, EXPIRED: 0, REFUNDED: 1,
    });
  });

  it("an order paid just before local midnight is yesterday; just after is today", async () => {
    const { productId, variant } = await createProduct("Tee", ["S"]);
    const line: Line[] = [{ productId, variantId: variant("S"), quantity: 1, unitPriceCents: 100 }];
    await insertOrder("PAID", new Date("2026-06-15T03:59:59.999Z"), line); // 23:59:59.999 NY on the 14th
    await insertOrder("PAID", new Date("2026-06-15T04:00:00.000Z"), line); // 00:00 NY on the 15th
    const k = (await get("/dashboard/kpis")).body.kpis;
    expect(k.revenue.today).toEqual({ orderCount: 1, revenueCents: 600 });
    expect(k.revenue.last7Days.orderCount).toBe(2);
  });

  it("counts orders needing review and low-stock variants", async () => {
    const { productId, variant } = await createProduct("Tee", ["S", "M"], 100);
    // Default low-stock threshold is 5: bring M down to 3 available.
    await container.prisma.productVariant.update({ where: { id: variant("M") }, data: { stockOnHand: 3 } });
    await insertOrder("PAID", ago(HOUR), [{ productId, variantId: variant("S"), quantity: 1, unitPriceCents: 100 }], { needsReview: true });
    const k = (await get("/dashboard/kpis")).body.kpis;
    expect(k.needsReviewCount).toBe(1);
    expect(k.lowStockCount).toBe(1);
  });

  it("with no sales the average order value is null", async () => {
    const k = (await get("/dashboard/kpis")).body.kpis;
    expect(k.revenue.last30Days).toEqual({ orderCount: 0, revenueCents: 0 });
    expect(k.averageOrderValueCents).toBeNull();
  });

  it("counts an order paid through the real flow (checkout -> startCapture -> markPaid)", async () => {
    const { variant } = await createProduct("Mug", ["ONE"], 10);
    const cartRes = await request(app)
      .post("/api/v1/cart/items")
      .set({ "X-Requested-With": "XMLHttpRequest", Origin: TEST_APP_ORIGIN, Authorization: customer.auth })
      .send({ variantId: variant("ONE"), quantity: 2 });
    expect(cartRes.status).toBe(200);
    const co = await request(app)
      .post("/api/v1/checkout")
      .set({ "X-Requested-With": "XMLHttpRequest", Origin: TEST_APP_ORIGIN, Authorization: customer.auth, "Idempotency-Key": "admin-test-key-1" })
      .send({ shippingAddress: { name: "Ada", line1: "1 Main St", city: "Springfield", postalCode: "12345", country: "US" }, phone: "+1 555 0100" });
    expect(co.status, JSON.stringify(co.body)).toBe(201);
    const order = await container.prisma.order.findUniqueOrThrow({ where: { orderNumber: co.body.order.orderNumber } });

    expect(await container.orderLifecycle.startCapture(order.id, { actor: "PAYMENT_PROVIDER" })).toBe(true);
    await container.prisma.$transaction((tx) => container.orderLifecycle.markPaid(order.id, "test capture", tx));

    const k = (await get("/dashboard/kpis")).body.kpis;
    expect(k.revenue.today).toEqual({ orderCount: 1, revenueCents: order.totalCents });
    expect(k.ordersByStatus.PAID).toBe(1);
  });

  it("serves the cached figures for up to 60 s (ADM-4)", async () => {
    const { productId, variant } = await createProduct("Tee", ["S"]);
    const first = (await get("/dashboard/kpis")).body.kpis;
    await insertOrder("PAID", ago(HOUR), [{ productId, variantId: variant("S"), quantity: 1, unitPriceCents: 100 }]);

    const second = (await get("/dashboard/kpis")).body.kpis;
    expect(second).toEqual(first); // still the cached value
    const ttl = await container.redis.ttl("cache:admin:kpis:v1");
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60);

    await container.redis.del("cache:admin:kpis:v1"); // what expiry does
    expect((await get("/dashboard/kpis")).body.kpis.revenue.today.orderCount).toBe(1);
  });
});

describe("GET /admin/dashboard/top-products (ADM-2)", () => {
  it("ranks products by units sold in the window, ties broken by revenue; respects the limit", async () => {
    const a = await createProduct("Alpha", ["S", "M"]);
    const b = await createProduct("Bravo", ["S"]);
    const c = await createProduct("Charlie", ["S"]);
    const d = await createProduct("Delta", ["S"]);
    const l = (p: typeof a, sku: string, quantity: number, unitPriceCents: number): Line => ({ productId: p.productId, variantId: p.variant(sku), quantity, unitPriceCents });
    // Alpha: 3 + 2 = 5 units across two variants and two orders
    await insertOrder("PAID", ago(DAY), [l(a, "S", 3, 1000), l(b, "S", 2, 500)]);
    await insertOrder("DELIVERED", ago(2 * DAY), [l(a, "M", 2, 1000), l(c, "S", 2, 900)]);
    // Bravo and Charlie tie on units (2); Charlie ranks higher on revenue (1800 > 1000).
    await insertOrder("REFUNDED", ago(DAY), [l(d, "S", 50, 100)]); // refunded: not counted
    await insertOrder("PAID", ago(10 * DAY), [l(d, "S", 40, 100)]); // outside a 7-day window

    const res = await get("/dashboard/top-products?days=7&limit=2");
    expect(res.status).toBe(200);
    expect(res.body.days).toBe(7);
    expect(res.body.items).toEqual([
      { productId: a.productId, productName: "Alpha", productSlug: a.slug, unitsSold: 5, revenueCents: 5000 },
      { productId: c.productId, productName: "Charlie", productSlug: c.slug, unitsSold: 2, revenueCents: 1800 },
    ]);

    const wide = (await get("/dashboard/top-products?days=30")).body.items.map((i: { productName: string }) => i.productName);
    expect(wide).toEqual(["Delta", "Alpha", "Charlie", "Bravo"]);
  });

  it("rejects a window other than 7, 30 or 90 days", async () => {
    const res = await get("/dashboard/top-products?days=14");
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_FAILED");
  });
});

// --- users -----------------------------------------------------------------------

describe("GET /admin/users (ADM-3)", () => {
  it("searches email and name case-insensitively, filters by role, pages newest first, never returns hashes", async () => {
    await makeUser("ada.lovelace@example.com", "CUSTOMER", "Ada Lovelace");
    await makeUser("grace@example.com", "CUSTOMER", "Grace Hopper");
    await makeUser("boss@example.com", "ADMIN", "ADA Admin");

    const byName = await get("/users?q=ADA");
    expect(byName.status).toBe(200);
    expect(byName.body.items.map((u: { email: string }) => u.email).sort()).toEqual(["ada.lovelace@example.com", "boss@example.com"]);
    expect(byName.body.items[0]).not.toHaveProperty("passwordHash");
    expect(Object.keys(byName.body.items[0]).sort()).toEqual(["createdAt", "email", "id", "lockedUntil", "name", "role"]);

    const admins = await get("/users?q=ada&role=ADMIN");
    expect(admins.body.items.map((u: { email: string }) => u.email)).toEqual(["boss@example.com"]);

    const page1 = await get("/users?limit=2");
    expect(page1.body).toMatchObject({ page: 1, limit: 2, hasMore: true });
    expect(page1.body.items).toHaveLength(2);
    const page3 = await get("/users?limit=2&page=3");
    expect(page3.body).toMatchObject({ page: 3, hasMore: false });
    expect(page3.body.items).toHaveLength(1); // 5 users in all
  });

  it("treats % and _ in the search as literal characters", async () => {
    await makeUser("a_b@example.com", "CUSTOMER", "Under Score");
    await makeUser("axb@example.com", "CUSTOMER", "100% Cotton");
    expect((await get("/users?q=a_b")).body.items.map((u: { email: string }) => u.email)).toEqual(["a_b@example.com"]);
    expect((await get("/users?q=100%25")).body.items.map((u: { email: string }) => u.email)).toEqual(["axb@example.com"]);
    expect((await get("/users?q=%25")).body.items.map((u: { email: string }) => u.email)).toEqual(["axb@example.com"]);
  });
});

describe("PATCH /admin/users/:id/role (ADM-3)", () => {
  const patch = (id: string, role: string, who: Who = admin) =>
    request(app).patch(`/api/v1/admin/users/${id}/role`).set("Authorization", who.auth).send({ role });

  async function addSession(userId: string) {
    await container.prisma.refreshToken.create({
      data: { userId, familyId: randomUUID(), tokenHash: createHash("sha256").update(randomUUID()).digest("hex"), expiresAt: ago(-DAY) },
    });
  }

  it("promotes a customer and writes an audit row in the same transaction", async () => {
    const res = await patch(customer.id, "ADMIN");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.user).toMatchObject({ id: customer.id, role: "ADMIN" });
    expect((await container.prisma.user.findUniqueOrThrow({ where: { id: customer.id } })).role).toBe("ADMIN");
    const audit = await container.prisma.auditLog.findMany();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actorUserId: admin.id, action: "user.role_change", entityType: "user", entityId: customer.id,
      before: { role: "CUSTOMER" }, after: { role: "ADMIN" },
    });
    expect(audit[0]!.ip).toBeTruthy();
  });

  it("demoting an admin revokes all of their refresh tokens", async () => {
    const second = await makeUser("second@example.com", "ADMIN");
    await addSession(second.id);
    await addSession(second.id);
    await addSession(admin.id);

    expect((await patch(second.id, "CUSTOMER")).status).toBe(200);
    const tokens = await container.prisma.refreshToken.findMany({ select: { userId: true, revokedAt: true } });
    expect(tokens.filter((t) => t.userId === second.id).every((t) => t.revokedAt !== null)).toBe(true);
    expect(tokens.filter((t) => t.userId === admin.id).every((t) => t.revokedAt === null)).toBe(true);
  });

  it("refuses to change your own role", async () => {
    const res = await patch(admin.id, "CUSTOMER");
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("CANNOT_CHANGE_OWN_ROLE");
  });

  it("refuses to demote the last admin, even for a just-demoted admin whose token is still valid", async () => {
    const second = await makeUser("second@example.com", "ADMIN");
    expect((await patch(second.id, "CUSTOMER")).status).toBe(200);
    // second's access token still says ADMIN for up to 15 minutes.
    const res = await patch(admin.id, "CUSTOMER", second);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("LAST_ADMIN");
    expect((await container.prisma.user.findUniqueOrThrow({ where: { id: admin.id } })).role).toBe("ADMIN");
  });

  it("two admins demoting each other at the same moment: exactly one succeeds", async () => {
    const second = await makeUser("second@example.com", "ADMIN");
    const [r1, r2] = await Promise.all([patch(second.id, "CUSTOMER", admin), patch(admin.id, "CUSTOMER", second)]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    expect([r1, r2].find((r) => r.status === 409)!.body.error.code).toBe("LAST_ADMIN");
    expect(await container.prisma.user.count({ where: { role: "ADMIN" } })).toBe(1);
    expect(await container.prisma.auditLog.count()).toBe(1);
  });

  it("no-op when the role is unchanged; 404 for an unknown user; 400 for a bad id or role", async () => {
    expect((await patch(customer.id, "CUSTOMER")).status).toBe(200);
    expect(await container.prisma.auditLog.count()).toBe(0);
    expect((await patch(randomUUID(), "ADMIN")).body.error.code).toBe("USER_NOT_FOUND");
    expect((await patch("not-a-uuid", "ADMIN")).status).toBe(400);
    expect((await patch(customer.id, "OWNER")).status).toBe(400);
  });
});
