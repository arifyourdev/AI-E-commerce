import { buildCreateProductBody, suggestSku, type CreateProductBody } from "./product-form";

/**
 * Pure logic of the "Add products in bulk" page: one table row is one simple
 * product (a single variant, at most one image). Options such as Size can be
 * added afterwards on the product's own page.
 */

export type RowImage =
  | { status: "uploading"; preview: string }
  | { status: "done"; preview: string; url: string }
  | { status: "error"; preview: string; message: string };

export type BulkRow = {
  key: string;
  brand: string;
  name: string;
  sku: string;
  /** False once the admin typed a SKU: renaming then leaves it alone. */
  skuAuto: boolean;
  categoryId: string;
  price: string;
  compareAt: string;
  stock: string;
  isActive: boolean;
  image: RowImage | null;
  /** Field → message, from the browser's checks or the API. "row" is for the whole row. */
  errors: Record<string, string>;
};

/** The fields a row shows errors on. */
export type RowField = "brand" | "name" | "sku" | "categoryId" | "price" | "compareAt" | "stock" | "image" | "row";

/** The suggested SKU for a name; empty while there is no name. */
const skuFor = (name: string) => (name.trim() ? suggestSku(name, {}) : "");

let counter = 0;
export function newRow(patch: Partial<BulkRow> = {}): BulkRow {
  const name = patch.name ?? "";
  return {
    key: `row-${++counter}`,
    brand: "",
    name,
    sku: skuFor(name),
    skuAuto: true,
    categoryId: "",
    price: "",
    compareAt: "",
    stock: "0",
    isActive: true,
    image: null,
    errors: {},
    ...patch,
  };
}

/** Name change; the SKU follows the name until the admin edits the SKU. */
export function renameRow(row: BulkRow, name: string): BulkRow {
  return { ...row, name, ...(row.skuAuto ? { sku: skuFor(name) } : {}) };
}

/** A row nobody has typed into yet (ignored when creating). */
export function isBlank(row: BulkRow): boolean {
  return !row.name.trim() && !row.price.trim() && !row.compareAt.trim() && (row.stock.trim() === "" || row.stock.trim() === "0") && !row.image;
}

/** Maps an API / form error path ("variants.0.priceCents", "images.0.url") to the row field it belongs to. */
export function fieldOf(path: string): RowField {
  if (path === "name" || path === "slug") return "name";
  if (path === "brand") return "brand";
  if (path === "categoryId") return "categoryId";
  if (path.startsWith("images")) return "image";
  if (path.endsWith(".sku")) return "sku";
  if (path.endsWith(".priceCents")) return "price";
  if (path.endsWith(".compareAtPriceCents")) return "compareAt";
  if (path.endsWith(".initialStock")) return "stock";
  return "row";
}

function byField(errors: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [path, message] of Object.entries(errors)) {
    const field = fieldOf(path);
    out[field] ??= message;
  }
  return out;
}

/** The request body for one row, or its errors (keyed by RowField). */
export function buildRowBody(row: BulkRow): { body: CreateProductBody } | { errors: Record<string, string> } {
  if (row.image?.status === "uploading") return { errors: { image: "The image is still uploading." } };
  if (row.image?.status === "error") return { errors: { image: "The image did not upload. Remove it or choose another." } };
  const built = buildCreateProductBody({
    name: row.name,
    brand: row.brand,
    colour: "",
    slug: "",
    description: "",
    categoryId: row.categoryId,
    isActive: row.isActive,
    images: row.image?.status === "done" ? [{ url: row.image.url, alt: [row.brand.trim(), row.name.trim()].filter(Boolean).join(" ") }] : [],
    options: [],
    variants: [{ options: {}, sku: row.sku, price: row.price, compareAt: row.compareAt, stock: row.stock }],
  });
  if ("errors" in built) return { errors: byField(built.errors) };
  return built;
}

export type BulkResult =
  | { index: number; ok: true; product: { id: string; name: string } }
  | { index: number; ok: false; error: { code: string; message: string; details?: unknown } };

/** Turns one failed API result into row errors. */
export function resultErrors(result: Extract<BulkResult, { ok: false }>): Record<string, string> {
  if (result.error.code === "SKU_TAKEN") return { sku: "This SKU is already used by another product." };
  if (result.error.code === "SLUG_TAKEN") return { name: "A product with this name (URL) already exists. Use a different name." };
  const details = Array.isArray(result.error.details) ? (result.error.details as Array<{ path?: unknown; message?: unknown }>) : [];
  const fields: Record<string, string> = {};
  for (const d of details) {
    if (typeof d.path === "string" && typeof d.message === "string") fields[d.path] ??= d.message;
  }
  const mapped = byField(fields);
  return Object.keys(mapped).length ? mapped : { row: result.error.message };
}

/** Splits a list into chunks of at most `size`. */
export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
