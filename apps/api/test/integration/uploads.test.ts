import type { Express } from "express";
import { rm } from "node:fs/promises";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadEnv } from "../../src/config/env.js";
import { buildContainer, type Container } from "../../src/container.js";
import { silentLogger } from "../support/fakes.js";
import { baseTestEnv } from "../support/test-keys.js";
import { TEST_DATABASE_URL, TEST_REDIS_URL } from "../support/test-env.js";

/** Image uploads to local disk, serving them at /uploads, and bulk product creation. */
const env = loadEnv({ ...baseTestEnv, DATABASE_URL: TEST_DATABASE_URL, REDIS_URL: TEST_REDIS_URL, RATE_LIMIT_GLOBAL_MAX: "100000", UPLOAD_MAX_BYTES: "20000" });

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

let container: Container;
let app: Express;
let adminAuth: string;
let customerAuth: string;

beforeAll(async () => {
  container = buildContainer(env, silentLogger);
  await container.connect();
  app = container.createHttpApp();
});

afterAll(async () => {
  await container.prisma.$executeRaw`TRUNCATE inventory_movements, product_variants, products, categories CASCADE`;
  await container.prisma.user.deleteMany();
  await container.dispose();
  await rm(env.UPLOADS_DIR, { recursive: true, force: true });
});

beforeEach(async () => {
  await container.prisma.$executeRaw`TRUNCATE inventory_movements, product_variants, products, categories CASCADE`;
  await container.redis.flushdb();
  await container.prisma.user.deleteMany();
  const admin = await container.prisma.user.create({ data: { email: "admin@example.com", name: "Admin", passwordHash: "x", role: "ADMIN" } });
  adminAuth = `Bearer ${await container.accessTokens.sign({ id: admin.id, role: "ADMIN" })}`;
  customerAuth = `Bearer ${await container.accessTokens.sign({ id: admin.id, role: "CUSTOMER" })}`;
});

const upload = (body: Buffer, auth = adminAuth, type = "image/png") =>
  request(app).post("/api/v1/admin/uploads/images?name=Canvas%20Tote.png").set("Authorization", auth).set("Content-Type", type).send(body);

describe("POST /api/v1/admin/uploads/images", () => {
  it("is for admins only", async () => {
    expect((await request(app).post("/api/v1/admin/uploads/images").set("Content-Type", "image/png").send(PNG)).status).toBe(401);
    expect((await upload(PNG, customerAuth)).status).toBe(403);
  });

  it("stores the image and serves it at the returned URL", async () => {
    const res = await upload(PNG);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.image.url).toMatch(/^\/uploads\/products\/canvas-tote-[0-9a-f]{8}\.png$/);

    const file = await request(app).get(res.body.image.url).buffer(true);
    expect(file.status).toBe(200);
    expect(file.headers["content-type"]).toBe("image/png");
    expect(file.headers["cache-control"]).toContain("immutable");
    expect(Buffer.from(file.body as Buffer)).toEqual(PNG);
  });

  it("rejects non-images, empty bodies and files over the size limit", async () => {
    expect((await upload(Buffer.from("<svg onload=alert(1)>".padEnd(40)), adminAuth, "image/svg+xml")).body.error.code).toBe("UNSUPPORTED_IMAGE");
    expect((await upload(Buffer.alloc(0))).body.error.code).toBe("IMAGE_REQUIRED");
    const big = await upload(Buffer.concat([PNG, Buffer.alloc(30_000)]));
    expect(big.status).toBe(413);
  });

  it("does not serve anything outside the uploads folder", async () => {
    expect((await request(app).get("/uploads/../package.json")).status).toBe(404);
    expect((await request(app).get("/uploads/products/missing.png")).status).toBe(404);
  });
});

describe("POST /api/v1/admin/products/bulk", () => {
  const simple = (name: string, sku: string, extra: object = {}) => ({
    name,
    images: [{ url: "/uploads/products/x.png", alt: name }],
    variants: [{ sku, priceCents: 1500, initialStock: 3, options: {} }],
    ...extra,
  });
  const bulk = (products: unknown[]) => request(app).post("/api/v1/admin/products/bulk").set("Authorization", adminAuth).send({ products });

  it("creates every valid product and reports each failure on its own", async () => {
    const res = await bulk([
      simple("Canvas Tote", "TOTE-1"),
      simple("Broken", "BRK-1", { variants: [] }),
      simple("Duplicate SKU", "TOTE-1"),
      simple("Mug", "MUG-1"),
    ]);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.created).toBe(2);
    expect(res.body.failed).toBe(2);
    const [tote, broken, dup, mug] = res.body.results;
    expect(tote).toMatchObject({ index: 0, ok: true, product: { name: "Canvas Tote", slug: "canvas-tote" } });
    expect(broken).toMatchObject({ index: 1, ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(broken.error.details[0].path).toBe("variants");
    expect(dup).toMatchObject({ index: 2, ok: false, error: { code: "SKU_TAKEN" } });
    expect(mug).toMatchObject({ index: 3, ok: true });

    expect(await container.prisma.product.count()).toBe(2);
    const stock = await request(app).get("/api/v1/admin/products").set("Authorization", adminAuth);
    expect(stock.body.items).toHaveLength(2);
  });

  it("limits the batch size", async () => {
    const many = Array.from({ length: 26 }, (_, i) => simple(`P${i}`, `P-${i}`));
    expect((await bulk(many)).status).toBe(400);
    expect((await bulk([])).status).toBe(400);
  });
});
