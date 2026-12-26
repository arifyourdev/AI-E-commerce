import { describe, expect, it } from "vitest";
import {
  createProductSchema,
  listProductsSchema,
  updateProductSchema,
  updateVariantSchema,
} from "../../src/modules/catalog/catalog.schemas.js";

const product = {
  name: "Classic Tee",
  options: [
    { name: "Size", values: ["S", "M"] },
    { name: "Colour", values: ["Black"] },
  ],
  variants: [
    { sku: "tee-s-blk", options: { Size: "S", Colour: "Black" }, priceCents: 1900 },
    { sku: "TEE-M-BLK", options: { size: "m", colour: "black" }, priceCents: 2100, compareAtPriceCents: 2500 },
  ],
};

const create = (body: unknown) => createProductSchema.body.safeParse(body);
const messages = (r: ReturnType<typeof create>) => r.error?.issues.map((i) => i.message).join(" | ") ?? "";

describe("createProductSchema", () => {
  it("accepts a product with options and applies defaults", () => {
    const r = create(product);
    expect(r.success).toBe(true);
    expect(r.data).toMatchObject({ description: "", isActive: true, images: [] });
    expect(r.data?.variants[0]).toMatchObject({ sku: "TEE-S-BLK", initialStock: 0, lowStockThreshold: 5, isActive: true });
  });

  it("accepts a simple product: no options, one variant", () => {
    expect(create({ name: "Mug", variants: [{ sku: "MUG", priceCents: 1200 }] }).success).toBe(true);
  });

  it("rejects several variants without options", () => {
    const r = create({ name: "Mug", variants: [{ sku: "A", priceCents: 1 }, { sku: "B", priceCents: 1 }] });
    expect(messages(r)).toMatch(/exactly one variant/);
  });

  it("rejects a variant that misses an option or uses an unknown value", () => {
    expect(messages(create({ ...product, variants: [{ sku: "X", options: { Size: "S" }, priceCents: 1 }] }))).toMatch(
      /exactly one value for each option/,
    );
    expect(
      messages(create({ ...product, variants: [{ sku: "X", options: { Size: "XL", Colour: "Black" }, priceCents: 1 }] })),
    ).toMatch(/"XL" is not a value/);
  });

  it("rejects duplicate SKUs (any case) and duplicate option combinations", () => {
    const dupSku = { ...product, variants: [product.variants[0], { ...product.variants[1], sku: "TEE-S-BLK" }] };
    expect(messages(create(dupSku))).toMatch(/SKU TEE-S-BLK is used twice/);
    const dupCombo = { ...product, variants: [product.variants[0], { ...product.variants[0], sku: "OTHER" }] };
    expect(messages(create(dupCombo))).toMatch(/same options/);
  });

  it("rejects duplicate option names and values (case-insensitive)", () => {
    expect(messages(create({ ...product, options: [{ name: "Size", values: ["S"] }, { name: "size", values: ["M"] }] }))).toMatch(
      /defined twice/,
    );
    expect(messages(create({ ...product, options: [{ name: "Size", values: ["S", "s"] }] }))).toMatch(/listed twice/);
  });

  it("rejects a compare-at price that is not above the price", () => {
    const r = create({ name: "Mug", variants: [{ sku: "MUG", priceCents: 1200, compareAtPriceCents: 1200 }] });
    expect(r.error?.issues[0]?.path).toEqual(["variants", 0, "compareAtPriceCents"]);
  });

  it("rejects http image URLs, bad slugs, bad SKUs and unknown fields", () => {
    for (const url of ["http://cdn.example.com/a.jpg", "javascript:alert(1)", "//evil.example/a.jpg", "data:image/png;base64,AA"]) {
      expect(create({ ...product, images: [{ url }] }).success, url).toBe(false);
    }
    expect(create({ ...product, images: [{ url: "https://cdn.example.com/a.jpg" }, { url: "/images/a.jpg" }] }).success).toBe(true);
    expect(create({ ...product, slug: "Not A Slug" }).success).toBe(false);
    expect(create({ ...product, variants: [{ sku: "bad sku", priceCents: 1 }], options: [] }).success).toBe(false);
    expect(create({ ...product, minPriceCents: 1 }).success).toBe(false);
  });

  it("rejects negative and fractional prices", () => {
    expect(create({ name: "Mug", variants: [{ sku: "MUG", priceCents: -1 }] }).success).toBe(false);
    expect(create({ name: "Mug", variants: [{ sku: "MUG", priceCents: 12.5 }] }).success).toBe(false);
  });
});

describe("update schemas", () => {
  it("need at least one field", () => {
    expect(updateProductSchema.body.safeParse({}).success).toBe(false);
    expect(updateVariantSchema.body.safeParse({}).success).toBe(false);
    expect(updateVariantSchema.body.safeParse({ compareAtPriceCents: null }).success).toBe(true);
  });
});

describe("listProductsSchema", () => {
  const list = (query: Record<string, unknown>) => listProductsSchema.query.safeParse(query);

  it("coerces query strings and applies defaults", () => {
    expect(list({ minPrice: "1000", page: "2" }).data).toMatchObject({ minPrice: 1000, page: 2, limit: 24 });
    expect(list({ minPrice: "" }).data?.minPrice).toBeUndefined();
  });

  it("caps limit and page", () => {
    expect(list({ limit: "101" }).success).toBe(false);
    expect(list({ page: "0" }).success).toBe(false);
    expect(list({ page: "101" }).success).toBe(false);
  });

  it("rejects minPrice above maxPrice, relevance without q, and 1-character searches", () => {
    expect(list({ minPrice: "500", maxPrice: "100" }).success).toBe(false);
    expect(list({ sort: "relevance" }).success).toBe(false);
    expect(list({ q: "a" }).success).toBe(false);
  });

  it("rejects repeated parameters (?q=a&q=b arrives as an array)", () => {
    expect(list({ q: ["mug", "tee"] }).success).toBe(false);
  });
});
