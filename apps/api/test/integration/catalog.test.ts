import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadEnv } from "../../src/config/env.js";
import { buildContainer, type Container } from "../../src/container.js";
import { silentLogger } from "../support/fakes.js";
import { baseTestEnv } from "../support/test-keys.js";
import { TEST_DATABASE_URL, TEST_REDIS_URL, UNREACHABLE_REDIS_URL } from "../support/test-env.js";

/**
 * The catalog through HTTP, against real Postgres (trigram search, locks,
 * unique indexes) and Redis (generation-based cache).
 */
const env = (redisUrl = TEST_REDIS_URL) =>
  loadEnv({ ...baseTestEnv, DATABASE_URL: TEST_DATABASE_URL, REDIS_URL: redisUrl, RATE_LIMIT_GLOBAL_MAX: "100000" });

let container: Container;
let app: Express;
let adminAuth: string;
let customerAuth: string;
let adminId: string;

beforeAll(async () => {
  container = buildContainer(env(), silentLogger);
  await container.connect();
  app = container.createHttpApp();
});

afterAll(async () => {
  await resetCatalog();
  await container.prisma.user.deleteMany();
  await container.dispose();
});

async function resetCatalog() {
  // CASCADE also empties tables that reference these (cart/order lines); the test database only.
  await container.prisma.$executeRaw`TRUNCATE inventory_movements, product_variants, products, categories CASCADE`;
}

beforeEach(async () => {
  await resetCatalog();
  await container.redis.flushdb();
  await container.prisma.user.deleteMany();
  const admin = await container.prisma.user.create({
    data: { email: "admin@example.com", name: "Admin", passwordHash: "x", role: "ADMIN" },
  });
  adminId = admin.id;
  adminAuth = `Bearer ${await container.accessTokens.sign({ id: admin.id, role: "ADMIN" })}`;
  customerAuth = `Bearer ${await container.accessTokens.sign({ id: admin.id, role: "CUSTOMER" })}`;
});

// --- helpers -------------------------------------------------------------------

const admin = {
  post: (path: string, body: object) => request(app).post(`/api/v1/admin${path}`).set("Authorization", adminAuth).send(body),
  patch: (path: string, body: object) => request(app).patch(`/api/v1/admin${path}`).set("Authorization", adminAuth).send(body),
  delete: (path: string) => request(app).delete(`/api/v1/admin${path}`).set("Authorization", adminAuth),
  get: (path: string) => request(app).get(`/api/v1/admin${path}`).set("Authorization", adminAuth),
};
const publicGet = (path: string) => request(app).get(`/api/v1${path}`);

const tee = (overrides: object = {}) => ({
  name: "Classic Tee",
  description: "Soft cotton tee.",
  images: [{ url: "https://cdn.example.com/tee.jpg", alt: "Tee" }],
  options: [
    { name: "Size", values: ["S", "M", "L"] },
    { name: "Colour", values: ["Black", "White"] },
  ],
  variants: [
    { sku: "TEE-S-BLK", options: { Size: "S", Colour: "Black" }, priceCents: 1900, initialStock: 10 },
    { sku: "TEE-M-BLK", options: { Size: "M", Colour: "Black" }, priceCents: 2100, compareAtPriceCents: 2500, initialStock: 2 },
    { sku: "TEE-L-WHT", options: { Size: "L", Colour: "White" }, priceCents: 2300 },
  ],
  ...overrides,
});

async function createProduct(body: object) {
  const res = await admin.post("/products", body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.product as { id: string; slug: string; variants: Array<{ id: string; sku: string }> };
}

async function createCategory(body: object) {
  const res = await admin.post("/categories", body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.category as { id: string; slug: string };
}

// --- tests ---------------------------------------------------------------------

describe("admin access", () => {
  it("requires a token (401) and the ADMIN role (403)", async () => {
    expect((await request(app).get("/api/v1/admin/products")).status).toBe(401);
    const res = await request(app).get("/api/v1/admin/products").set("Authorization", customerAuth);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("FORBIDDEN");
  });

  it("marks admin responses as not cacheable", async () => {
    expect((await admin.get("/products")).headers["cache-control"]).toBe("no-store");
  });
});

describe("categories", () => {
  it("creates a one-level tree and serves it publicly", async () => {
    const apparel = await createCategory({ name: "Apparel", position: 1 });
    expect(apparel.slug).toBe("apparel");
    await createCategory({ name: "T-Shirts", parentId: apparel.id });
    await createCategory({ name: "Kitchen", position: 0 });

    const res = await publicGet("/categories");
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("public, max-age=60");
    expect(res.body.categories.map((c: { slug: string }) => c.slug)).toEqual(["kitchen", "apparel"]);
    expect(res.body.categories[1].children.map((c: { slug: string }) => c.slug)).toEqual(["t-shirts"]);
  });

  it("enforces one level, unique slugs, and no delete while children exist", async () => {
    const top = await createCategory({ name: "Apparel" });
    const sub = await createCategory({ name: "Tees", parentId: top.id });

    const deep = await admin.post("/categories", { name: "Deep", parentId: sub.id });
    expect(deep.status).toBe(422);
    expect(deep.body.error.code).toBe("CATEGORY_TOO_DEEP");

    const other = await createCategory({ name: "Kitchen" });
    const move = await admin.patch(`/categories/${top.id}`, { parentId: other.id });
    expect(move.body.error.code).toBe("CATEGORY_IS_PARENT");

    expect((await admin.post("/categories", { name: "Apparel" })).body.error.code).toBe("SLUG_TAKEN");

    const del = await admin.delete(`/categories/${top.id}`);
    expect(del.status).toBe(409);
    expect(del.body.error.code).toBe("CATEGORY_HAS_CHILDREN");
    expect((await admin.delete(`/categories/${sub.id}`)).status).toBe(204);
    expect((await admin.delete(`/categories/${sub.id}`)).status).toBe(404);
  });

  it("asks for an explicit slug when none can be made from the name", async () => {
    const res = await admin.post("/categories", { name: "茶具" });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("SLUG_REQUIRED");
    expect((await admin.post("/categories", { name: "茶具", slug: "tea-ware" })).status).toBe(201);
  });
});

describe("creating products", () => {
  it("creates options, variants, stock movements and the price range in one go", async () => {
    const product = await createProduct(tee());
    const res = await admin.get(`/products/${product.id}`);
    expect(res.body.product).toMatchObject({
      slug: "classic-tee",
      isActive: true,
      priceRange: { minCents: 1900, maxCents: 2300 },
      options: [
        { name: "Size", values: ["S", "M", "L"] },
        { name: "Colour", values: ["Black", "White"] },
      ],
    });
    expect(res.body.product.variants[1]).toMatchObject({
      sku: "TEE-M-BLK",
      options: { Size: "M", Colour: "Black" },
      stockOnHand: 2,
      stockReserved: 0,
      available: 2,
    });

    const movements = await container.prisma.inventoryMovement.findMany({ orderBy: { id: "asc" } });
    expect(movements.map((m) => [m.delta, m.reason, m.actorUserId])).toEqual([
      [10, "INITIAL_STOCK", adminId],
      [2, "INITIAL_STOCK", adminId],
    ]); // no row for the variant created with 0 stock
  });

  it("rejects a taken slug or SKU with 409 and creates nothing", async () => {
    await createProduct(tee());
    // A slug the admin typed is never changed; an automatic one would become "classic-tee-2".
    const sameSlug = await admin.post("/products", tee({ slug: "classic-tee", variants: [{ sku: "OTHER", options: { Size: "S", Colour: "Black" }, priceCents: 1 }] }));
    expect(sameSlug.status).toBe(409);
    expect(sameSlug.body.error.code).toBe("SLUG_TAKEN");

    const sameSku = await admin.post("/products", tee({ slug: "tee-2" }));
    expect(sameSku.status).toBe(409);
    expect(sameSku.body.error.code).toBe("SKU_TAKEN");
    expect([...sameSku.body.error.details.skus].sort()).toEqual(["TEE-L-WHT", "TEE-M-BLK", "TEE-S-BLK"]);
    expect(await container.prisma.product.count()).toBe(1);
  });

  it("lets exactly one of two simultaneous creates with the same slug succeed", async () => {
    const a = tee({ variants: [{ sku: "A-1", options: { Size: "S", Colour: "Black" }, priceCents: 1 }] });
    const b = tee({ variants: [{ sku: "B-1", options: { Size: "S", Colour: "Black" }, priceCents: 1 }] });
    const results = await Promise.all([admin.post("/products", a), admin.post("/products", b)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await container.prisma.product.count()).toBe(1);
  });

  it("rejects an unknown category with 422", async () => {
    const res = await admin.post("/products", tee({ categoryId: "01900000-0000-7000-8000-000000000000" }));
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("CATEGORY_NOT_FOUND");
  });

  it("reports every validation problem at once", async () => {
    const res = await admin.post("/products", {
      name: "",
      variants: [{ sku: "bad sku", priceCents: -5 }],
    });
    expect(res.status).toBe(400);
    expect(res.body.error.details.length).toBeGreaterThanOrEqual(3);
  });
});

describe("public listing", () => {
  beforeEach(async () => {
    const apparel = await createCategory({ name: "Apparel" });
    const tees = await createCategory({ name: "Tees", parentId: apparel.id });
    const kitchen = await createCategory({ name: "Kitchen" });
    await createProduct(tee({ categoryId: tees.id }));
    await createProduct({ name: "Stoneware Mug", categoryId: kitchen.id, variants: [{ sku: "MUG", priceCents: 1200, initialStock: 5 }] });
    await createProduct({ name: "100% Wool Scarf", categoryId: apparel.id, variants: [{ sku: "SCARF", priceCents: 4500 }] });
    await createProduct({ name: "Hidden Draft", isActive: false, variants: [{ sku: "DRAFT", priceCents: 100 }] });
  });

  const slugs = (res: { body: { items: Array<{ slug: string }> } }) => res.body.items.map((i) => i.slug);

  it("lists only visible products, newest first, with price range, image and stock flag", async () => {
    const res = await publicGet("/products");
    expect(res.status).toBe(200);
    expect(slugs(res)).toEqual(["100-wool-scarf", "stoneware-mug", "classic-tee"]);
    expect(res.body.items[2]).toMatchObject({
      name: "Classic Tee",
      category: { slug: "tees", name: "Tees" },
      priceRange: { minCents: 1900, maxCents: 2300 },
      image: { url: "https://cdn.example.com/tee.jpg", alt: "Tee" },
      inStock: true,
    });
    expect(res.body.items[0]).toMatchObject({ inStock: false, image: null });
    expect(res.body).toMatchObject({ page: 1, limit: 24, hasMore: false });
  });

  it("filters by category including sub-categories", async () => {
    expect(slugs(await publicGet("/products?category=apparel")).sort()).toEqual(["100-wool-scarf", "classic-tee"]);
    expect(slugs(await publicGet("/products?category=tees"))).toEqual(["classic-tee"]);
    expect(slugs(await publicGet("/products?category=nothing-here"))).toEqual([]);
  });

  it("filters by price: products with ANY variant in the range", async () => {
    expect(slugs(await publicGet("/products?minPrice=2200&maxPrice=3000"))).toEqual(["classic-tee"]);
    expect(slugs(await publicGet("/products?maxPrice=1500"))).toEqual(["stoneware-mug"]);
  });

  it("searches names case-insensitively by partial word, with wildcards taken literally", async () => {
    expect(slugs(await publicGet("/products?q=WARE"))).toEqual(["stoneware-mug"]);
    expect(slugs(await publicGet("/products?q=0%25"))).toEqual(["100-wool-scarf"]); // "0%"
    expect(slugs(await publicGet("/products?q=%25%25"))).toEqual([]); // "%%" matches nothing, not everything
    expect(slugs(await publicGet("/products?q=t_e"))).toEqual([]); // "_" is not a wildcard
  });

  it("sorts by price, name and relevance", async () => {
    expect(slugs(await publicGet("/products?sort=price_asc"))).toEqual(["stoneware-mug", "classic-tee", "100-wool-scarf"]);
    expect(slugs(await publicGet("/products?sort=price_desc"))).toEqual(["100-wool-scarf", "classic-tee", "stoneware-mug"]);
    expect(slugs(await publicGet("/products?sort=name"))).toEqual(["100-wool-scarf", "classic-tee", "stoneware-mug"]);
    expect(slugs(await publicGet("/products?q=mug&sort=relevance"))[0]).toBe("stoneware-mug");
  });

  it("paginates with hasMore", async () => {
    const first = await publicGet("/products?limit=2");
    expect(first.body).toMatchObject({ page: 1, limit: 2, hasMore: true });
    const second = await publicGet("/products?limit=2&page=2");
    expect(second.body.hasMore).toBe(false);
    expect([...slugs(first), ...slugs(second)]).toHaveLength(3);
  });

  it("validates the query", async () => {
    const res = await publicGet("/products?minPrice=abc&limit=500&sort=cheapest");
    expect(res.status).toBe(400);
    expect(res.body.error.details.map((d: { path: string }) => d.path).sort()).toEqual(["limit", "minPrice", "sort"]);
  });
});

describe("public product detail", () => {
  it("shows active variants with live stock flags, without stock numbers", async () => {
    const product = await createProduct(tee());
    const res = await publicGet("/products/classic-tee");
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("public, max-age=15");
    const variants = res.body.product.variants as Array<Record<string, unknown>>;
    expect(variants.map((v) => [v.sku, v.inStock, v.lowStock])).toEqual([
      ["TEE-S-BLK", true, false],
      ["TEE-M-BLK", true, true], // 2 left, threshold 5
      ["TEE-L-WHT", false, false],
    ]);
    expect(variants[0]).not.toHaveProperty("stockOnHand");
    expect(variants[0]).not.toHaveProperty("available");

    // Stock changes show up immediately, although the product itself is cached.
    await container.prisma.productVariant.update({ where: { id: product.variants[2]!.id }, data: { stockOnHand: 50 } });
    const again = await publicGet("/products/classic-tee");
    expect(again.body.product.variants[2].inStock).toBe(true);
  });

  it("returns 404 for unknown, inactive and deleted products", async () => {
    expect((await publicGet("/products/nope")).body.error.code).toBe("PRODUCT_NOT_FOUND");
    await createProduct({ name: "Draft", isActive: false, variants: [{ sku: "D", priceCents: 1 }] });
    expect((await publicGet("/products/draft")).status).toBe(404);
    const p = await createProduct({ name: "Gone", variants: [{ sku: "G", priceCents: 1 }] });
    expect((await publicGet("/products/gone")).status).toBe(200);
    expect((await admin.delete(`/products/${p.id}`)).status).toBe(204);
    expect((await publicGet("/products/gone")).status).toBe(404);
  });
});

describe("caching", () => {
  it("serves cached pages until an admin write invalidates them", async () => {
    const product = await createProduct({ name: "Stoneware Mug", variants: [{ sku: "MUG", priceCents: 1200 }] });
    expect((await publicGet("/products")).body.items[0].name).toBe("Stoneware Mug");

    // A change that bypasses the service is NOT seen: proves the page is cached.
    await container.prisma.product.update({ where: { id: product.id }, data: { name: "Renamed Directly" } });
    expect((await publicGet("/products")).body.items[0].name).toBe("Stoneware Mug");
    expect((await publicGet("/products/stoneware-mug")).body.product.name).toBe("Renamed Directly"); // detail not cached yet

    // A write through the admin API bumps the generation: every page is fresh.
    expect((await admin.patch(`/products/${product.id}`, { name: "Big Mug" })).status).toBe(200);
    expect((await publicGet("/products")).body.items[0].name).toBe("Big Mug");
    expect((await publicGet("/products/stoneware-mug")).body.product.name).toBe("Big Mug");
  });

  it("keeps serving the catalog from Postgres when Redis is down", async () => {
    await createProduct({ name: "Stoneware Mug", variants: [{ sku: "MUG", priceCents: 1200 }] });
    const down = buildContainer(env(UNREACHABLE_REDIS_URL), silentLogger);
    try {
      await down.connect();
      const downApp = down.createHttpApp();
      expect((await request(downApp).get("/api/v1/products")).body.items).toHaveLength(1);
      expect((await request(downApp).get("/api/v1/products/stoneware-mug")).status).toBe(200);
    } finally {
      await down.dispose();
    }
  });
});

describe("updating products and variants", () => {
  it("updates fields, replaces images and keeps the slug unique", async () => {
    const p = await createProduct(tee());
    await createProduct({ name: "Mug", variants: [{ sku: "MUG", priceCents: 1 }] });
    const res = await admin.patch(`/products/${p.id}`, {
      description: "New text",
      brand: "  Kestrel ",
      images: [{ url: "https://cdn.example.com/b.jpg" }, { url: "https://cdn.example.com/c.jpg", alt: "C", optionValue: "White" }],
    });
    expect(res.status).toBe(200);
    expect(res.body.product.description).toBe("New text");
    expect(res.body.product.brand).toBe("Kestrel");
    expect(res.body.product.images).toEqual([
      { url: "https://cdn.example.com/b.jpg", alt: "", optionValue: null },
      { url: "https://cdn.example.com/c.jpg", alt: "C", optionValue: "White" },
    ]);
    const pub = await publicGet(`/products/${p.slug}`);
    expect(pub.body.product).toMatchObject({ brand: "Kestrel", images: [{ optionValue: null }, { optionValue: "White" }] });
    expect((await publicGet("/products?q=kestrel")).body.items.map((i: { brand: string }) => i.brand)).toEqual(["Kestrel"]);
    expect((await admin.patch(`/products/${p.id}`, { slug: "mug" })).body.error.code).toBe("SLUG_TAKEN");
    expect((await admin.patch("/products/01900000-0000-7000-8000-000000000000", { name: "x" })).status).toBe(404);
  });

  it("adds a variant, creating a new option value when needed", async () => {
    const p = await createProduct(tee());
    const res = await admin.post(`/products/${p.id}/variants`, {
      sku: "TEE-XL-BLK",
      options: { size: "XL", colour: "black" },
      priceCents: 2600,
      initialStock: 3,
    });
    expect(res.status).toBe(201);
    expect(res.body.product.options[0].values).toEqual(["S", "M", "L", "XL"]);
    expect(res.body.product.priceRange).toEqual({ minCents: 1900, maxCents: 2600 });
    const added = res.body.product.variants.find((v: { sku: string }) => v.sku === "TEE-XL-BLK");
    expect(added).toMatchObject({ options: { Size: "XL", Colour: "Black" }, stockOnHand: 3 });
  });

  it("rejects variants with missing options, duplicate combinations, or on a product without options", async () => {
    const p = await createProduct(tee());
    const missing = await admin.post(`/products/${p.id}/variants`, { sku: "X", options: { Size: "S" }, priceCents: 1 });
    expect(missing.status).toBe(422);
    expect(missing.body.error).toMatchObject({ code: "VARIANT_OPTIONS_MISMATCH", details: { expected: ["Size", "Colour"] } });

    const dup = await admin.post(`/products/${p.id}/variants`, { sku: "X", options: { Size: "s", Colour: "BLACK" }, priceCents: 1 });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe("VARIANT_EXISTS");

    const simple = await createProduct({ name: "Mug", variants: [{ sku: "MUG", priceCents: 1 }] });
    const res = await admin.post(`/products/${simple.id}/variants`, { sku: "MUG-2", priceCents: 1 });
    expect(res.body.error.code).toBe("PRODUCT_HAS_NO_OPTIONS");
  });

  it("updates variant prices and keeps the product price range in step", async () => {
    const p = await createProduct(tee());
    const cheapest = p.variants.find((v) => v.sku === "TEE-S-BLK")!;
    const res = await admin.patch(`/variants/${cheapest.id}`, { priceCents: 999 });
    expect(res.body.product.priceRange).toEqual({ minCents: 999, maxCents: 2300 });

    // Deactivating the cheapest variant raises "from" price; deactivating all hides the product.
    await admin.patch(`/variants/${cheapest.id}`, { isActive: false });
    expect((await publicGet("/products/classic-tee")).body.product.priceRange.minCents).toBe(2100);
    for (const v of p.variants) await admin.patch(`/variants/${v.id}`, { isActive: false });
    expect((await publicGet("/products/classic-tee")).status).toBe(404);
  });

  it("checks compare-at against the stored price (422) and SKU uniqueness (409)", async () => {
    const p = await createProduct(tee());
    const m = p.variants.find((v) => v.sku === "TEE-M-BLK")!;
    const low = await admin.patch(`/variants/${m.id}`, { priceCents: 3000 }); // compare-at is 2500
    expect(low.status).toBe(422);
    expect(low.body.error.code).toBe("COMPARE_AT_PRICE_TOO_LOW");
    expect((await admin.patch(`/variants/${m.id}`, { priceCents: 3000, compareAtPriceCents: null })).status).toBe(200);
    expect((await admin.patch(`/variants/${m.id}`, { sku: "tee-s-blk" })).body.error.code).toBe("SKU_TAKEN");
  });
});

describe("admin listing and delete", () => {
  it("lists by status, including deleted products", async () => {
    const a = await createProduct({ name: "Active Mug", variants: [{ sku: "A", priceCents: 1 }] });
    await createProduct({ name: "Draft Mug", isActive: false, variants: [{ sku: "B", priceCents: 1 }] });
    const c = await createProduct({ name: "Old Mug", variants: [{ sku: "C", priceCents: 1 }] });
    await admin.delete(`/products/${c.id}`);

    const names = async (q: string) => ((await admin.get(`/products${q}`)).body.items as Array<{ name: string }>).map((i) => i.name);
    expect((await names("")).sort()).toEqual(["Active Mug", "Draft Mug"]);
    expect(await names("?status=inactive")).toEqual(["Draft Mug"]);
    expect(await names("?status=deleted")).toEqual(["Old Mug"]);
    expect(await names("?q=active")).toEqual(["Active Mug"]);

    expect((await admin.delete(`/products/${c.id}`)).status).toBe(404); // already deleted
    expect((await admin.get(`/products/${a.id}`)).body.product.deletedAt).toBeNull();
    expect((await admin.get(`/products/${c.id}`)).body.product.deletedAt).not.toBeNull();
  });
});

describe("colours as separate products (style groups)", () => {
  const colourway = (colour: string, sku: string, extra: object = {}) => ({
    brand: "Levis",
    name: "Men Round Neck Tshirt",
    colour,
    images: [{ url: `/uploads/products/${colour.toLowerCase()}.jpg`, alt: colour }],
    options: [{ name: "Size", values: ["S", "M"] }],
    variants: [
      { sku: `${sku}-S`, options: { Size: "S" }, priceCents: 4210, compareAtPriceCents: 6490, initialStock: 3 },
      { sku: `${sku}-M`, options: { Size: "M" }, priceCents: 4210, initialStock: 3 },
    ],
    ...extra,
  });

  it("gives each colour its own URL and links the colours of a style", async () => {
    const white = await createProduct(colourway("White", "TEE-W"));
    expect(white.slug).toBe("levis-men-round-neck-tshirt-white");
    // Alone: no "More colours" row.
    expect((await publicGet(`/products/${white.slug}`)).body.product.colours).toEqual([]);

    const red = await createProduct(colourway("Red", "TEE-R", { colourOf: white.id }));
    const grey = await createProduct(colourway("Grey", "TEE-G", { colourOf: red.id, isActive: false }));
    expect(red.slug).toBe("levis-men-round-neck-tshirt-red");

    const pub = (await publicGet(`/products/${red.slug}`)).body.product;
    expect(pub.colour).toBe("Red");
    // Hidden colours are not linked from the store.
    expect(pub.colours).toEqual([
      { id: white.id, slug: white.slug, colour: "White", image: { url: "/uploads/products/white.jpg", alt: "White", optionValue: null } },
      { id: red.id, slug: red.slug, colour: "Red", image: { url: "/uploads/products/red.jpg", alt: "Red", optionValue: null } },
    ]);

    // The admin sees every colour, hidden ones too, and all share one group.
    const adm = (await admin.get(`/products/${white.id}`)).body.product;
    expect(adm.colours.map((c: { colour: string; isActive: boolean }) => [c.colour, c.isActive])).toEqual([
      ["White", true],
      ["Red", true],
      ["Grey", false],
    ]);
    expect(adm.groupId).toBeTruthy();
    expect((await admin.get(`/products/${grey.id}`)).body.product.groupId).toBe(adm.groupId);

    // Search finds a colour.
    expect((await publicGet("/products?q=red")).body.items.map((i: { slug: string }) => i.slug)).toEqual([red.slug]);
  });

  it("makes automatic slugs unique and rejects an unknown source product", async () => {
    const a = await createProduct(colourway("White", "DUP-A"));
    const b = await createProduct(colourway("White", "DUP-B"));
    expect([a.slug, b.slug]).toEqual(["levis-men-round-neck-tshirt-white", "levis-men-round-neck-tshirt-white-2"]);
    const res = await admin.post("/products", colourway("Blue", "BLU", { colourOf: "01900000-0000-7000-8000-000000000000" }));
    expect(res.body.error.code).toBe("COLOUR_SOURCE_NOT_FOUND");
  });
});
