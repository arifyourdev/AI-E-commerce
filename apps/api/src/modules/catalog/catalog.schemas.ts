import { z } from "zod";
import { optionSignature, SLUG_PATTERN } from "./catalog.utils.js";

// --- Building blocks ---------------------------------------------------------

const MAX_PRICE_CENTS = 100_000_000; // $1,000,000
const MAX_STOCK = 1_000_000;

const slug = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(200)
  .regex(SLUG_PATTERN, "Use lower-case letters, digits and single dashes (e.g. classic-tee).");

const id = z.uuid({ error: "Must be a valid ID." });
const cents = z.number().int().min(0).max(MAX_PRICE_CENTS);
const text = (max: number) => z.string().trim().min(1).max(max);

/** Query strings arrive as text; an empty value ("?minPrice=") means "not given". */
const queryInt = (min: number, max: number) =>
  z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(min).max(max).optional());

/**
 * An https URL (CDN) or a path on the shop's own origin ("/images/tee.jpg").
 * Never http (mixed content), javascript:, data: or protocol-relative "//host".
 */
const imageUrl = z
  .string()
  .trim()
  .max(2048)
  .refine(
    (v) => /^\/(?!\/)\S*$/.test(v) || z.url({ protocol: /^https$/ }).safeParse(v).success,
    "Image URLs must be https:// URLs or paths starting with /.",
  );

const image = z.strictObject({
  url: imageUrl,
  alt: z.string().trim().max(200).default(""),
  /** The option value the photo shows, e.g. "Red"; omit or null for "any". */
  optionValue: z
    .string()
    .trim()
    .max(100)
    .nullish()
    .transform((v) => v || null),
});

/** Up to 30: several photos for each colour. */
const images = z.array(image).max(30, "At most 30 images.");

/** SKUs: letters, digits, dot, dash, underscore; stored upper-case. */
const sku = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, "SKU: 1–64 letters, digits, '.', '-' or '_'.")
  .transform((s) => s.toUpperCase());

const variantFields = {
  sku,
  priceCents: cents,
  compareAtPriceCents: cents.nullable().optional(),
  lowStockThreshold: z.number().int().min(0).max(MAX_STOCK).default(5),
  isActive: z.boolean().default(true),
};

const compareAtAbovePrice = (v: { priceCents: number; compareAtPriceCents?: number | null | undefined }) =>
  v.compareAtPriceCents == null || v.compareAtPriceCents > v.priceCents;
const compareAtMessage = { error: "compareAtPriceCents must be greater than priceCents.", path: ["compareAtPriceCents"] };

export const variantInput = z
  .strictObject({
    ...variantFields,
    /** Option name → value, e.g. { "Size": "M", "Colour": "Black" }. Empty for a product without options. */
    options: z.record(z.string().trim().min(1).max(50), z.string().trim().min(1).max(50)).default({}),
    /** Stock received with the new variant; recorded as an INITIAL_STOCK inventory movement. */
    initialStock: z.number().int().min(0).max(MAX_STOCK).default(0),
  })
  .refine(compareAtAbovePrice, compareAtMessage);

export type VariantInput = z.output<typeof variantInput>;

const optionDefinition = z.strictObject({
  name: text(50),
  values: z.array(text(50)).min(1).max(50),
});

const atLeastOneField = (o: object) => Object.keys(o).length > 0;
const atLeastOneFieldMessage = { error: "Send at least one field to change." };

const lower = (s: string) => s.toLowerCase();
function duplicates(items: string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const item of items) (seen.has(item) ? dup : seen).add(item);
  return [...dup];
}

// --- Public ------------------------------------------------------------------

export const PRODUCT_SORTS = ["relevance", "newest", "price_asc", "price_desc", "name"] as const;
export type ProductSort = (typeof PRODUCT_SORTS)[number];

export const listProductsSchema = {
  query: z
    .object({
      /** Partial, case-insensitive match on the product name (trigram index). */
      q: z.string().trim().min(2, "Search needs at least 2 characters.").max(100).optional(),
      /** Category slug; includes its sub-categories. */
      category: slug.optional(),
      minPrice: queryInt(0, MAX_PRICE_CENTS),
      maxPrice: queryInt(0, MAX_PRICE_CENTS),
      sort: z.enum(PRODUCT_SORTS).optional(),
      page: queryInt(1, 100).transform((v) => v ?? 1),
      limit: queryInt(1, 100).transform((v) => v ?? 24),
    })
    .refine((q) => q.minPrice === undefined || q.maxPrice === undefined || q.minPrice <= q.maxPrice, {
      error: "minPrice must not be greater than maxPrice.",
      path: ["minPrice"],
    })
    .refine((q) => q.sort !== "relevance" || q.q !== undefined, {
      error: "sort=relevance needs a search term (q).",
      path: ["sort"],
    }),
};
export type ListProductsQuery = z.output<typeof listProductsSchema.query>;

export const productSlugSchema = { params: z.object({ slug }) };

// --- Admin: categories -------------------------------------------------------

export const idParamsSchema = { params: z.object({ id }) };

export const createCategorySchema = {
  body: z.strictObject({
    name: text(100),
    /** Defaults to a slug made from the name. */
    slug: slug.max(120).optional(),
    parentId: id.nullable().optional(),
    position: z.number().int().min(0).max(10_000).default(0),
  }),
};
export type CreateCategoryInput = z.output<typeof createCategorySchema.body>;

export const updateCategorySchema = {
  params: idParamsSchema.params,
  body: z
    .strictObject({
      name: text(100),
      slug: slug.max(120),
      parentId: id.nullable(),
      position: z.number().int().min(0).max(10_000),
    })
    .partial()
    .refine(atLeastOneField, atLeastOneFieldMessage),
};
export type UpdateCategoryInput = z.output<typeof updateCategorySchema.body>;

// --- Admin: products ---------------------------------------------------------

export const createProductSchema = {
  body: z
    .strictObject({
      name: text(200),
      brand: z.string().trim().max(100).default(""),
      /** This colourway's colour, e.g. "White". */
      colour: z.string().trim().max(50).default(""),
      /** Create this product as another colour of that product (same style group). */
      colourOf: id.optional(),
      slug: slug.optional(),
      description: z.string().trim().max(20_000).default(""),
      categoryId: id.nullable().optional(),
      isActive: z.boolean().default(true),
      images: images.default([]),
      /** Option types such as Size and Colour (at most 3). Leave empty for a product with one variant. */
      options: z.array(optionDefinition).max(3, "At most 3 option types.").default([]),
      variants: z.array(variantInput).min(1, "A product needs at least one variant.").max(100),
    })
    .superRefine((p, ctx) => {
      const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });

      const optionNames = p.options.map((o) => lower(o.name));
      for (const name of duplicates(optionNames)) issue(["options"], `Option "${name}" is defined twice.`);
      p.options.forEach((o, i) => {
        for (const v of duplicates(o.values.map(lower))) issue(["options", i, "values"], `Value "${v}" is listed twice.`);
      });

      if (p.options.length === 0 && p.variants.length > 1) {
        issue(["variants"], "A product without options has exactly one variant. Define options (e.g. Size) for more.");
      }

      const allowed = new Map(p.options.map((o) => [lower(o.name), new Set(o.values.map(lower))]));
      p.variants.forEach((v, i) => {
        const given = Object.keys(v.options).map(lower);
        const missing = optionNames.filter((n) => !given.includes(n));
        const unknown = given.filter((n) => !allowed.has(n));
        if (missing.length || unknown.length || given.length !== new Set(given).size) {
          issue(["variants", i, "options"], `Give exactly one value for each option: ${p.options.map((o) => o.name).join(", ") || "(none)"}.`);
          return;
        }
        for (const [name, value] of Object.entries(v.options)) {
          if (!allowed.get(lower(name))?.has(lower(value))) {
            issue(["variants", i, "options", name], `"${value}" is not a value of option "${name}".`);
          }
        }
      });

      for (const s of duplicates(p.variants.map((v) => v.sku))) issue(["variants"], `SKU ${s} is used twice.`);
      for (const s of duplicates(p.variants.map((v) => optionSignature(v.options)))) {
        issue(["variants"], `Two variants have the same options (${s || "none"}).`);
      }
    }),
};
export type CreateProductInput = z.output<typeof createProductSchema.body>;

/** Most products one bulk request may create (each is still checked and created on its own). */
export const BULK_CREATE_MAX = 25;

/**
 * POST /admin/products/bulk. Items are only required to be objects here: each
 * one is validated against createProductSchema separately, so one bad row is
 * reported on its own and does not stop the others.
 */
export const bulkCreateProductsSchema = {
  body: z.strictObject({
    products: z
      .array(z.record(z.string(), z.unknown()))
      .min(1, "Send at least one product.")
      .max(BULK_CREATE_MAX, `At most ${BULK_CREATE_MAX} products per request.`),
  }),
};

export const updateProductSchema = {
  params: idParamsSchema.params,
  body: z
    .strictObject({
      name: text(200),
      brand: z.string().trim().max(100),
      colour: z.string().trim().max(50),
      slug,
      description: z.string().trim().max(20_000),
      categoryId: id.nullable(),
      isActive: z.boolean(),
      /** Replaces the whole image list. */
      images,
    })
    .partial()
    .refine(atLeastOneField, atLeastOneFieldMessage),
};
export type UpdateProductInput = z.output<typeof updateProductSchema.body>;

export const ADMIN_PRODUCT_STATUSES = ["active", "inactive", "deleted"] as const;

export const adminListProductsSchema = {
  query: z.object({
    q: z.string().trim().min(1).max(100).optional(),
    /** Without a status: active and inactive, not deleted. */
    status: z.enum(ADMIN_PRODUCT_STATUSES).optional(),
    page: queryInt(1, 1000).transform((v) => v ?? 1),
    limit: queryInt(1, 100).transform((v) => v ?? 50),
  }),
};
export type AdminListProductsQuery = z.output<typeof adminListProductsSchema.query>;

export const createVariantSchema = { params: idParamsSchema.params, body: variantInput };

export const updateVariantSchema = {
  params: idParamsSchema.params,
  body: z
    .strictObject({
      sku,
      priceCents: cents,
      compareAtPriceCents: cents.nullable(),
      lowStockThreshold: z.number().int().min(0).max(MAX_STOCK),
      isActive: z.boolean(),
    })
    .partial()
    .refine(atLeastOneField, atLeastOneFieldMessage),
};
export type UpdateVariantInput = z.output<typeof updateVariantSchema.body>;
