import { centsToInput, parseDollars } from "./format";
import { colourOption, orderPhotos } from "./photos";
import type { AdminProduct, Image, ProductOption } from "./types";

/**
 * Pure logic of the "new product" form: option definitions → the variant
 * matrix, and the form state → the POST /admin/products body. Kept out of the
 * component so it can be unit-tested.
 */

export type OptionDraft = { name: string; values: string };
export type VariantDraft = {
  options: Record<string, string>;
  sku: string;
  price: string;
  compareAt: string;
  stock: string;
};

export const MAX_OPTIONS = 3;
export const MAX_VARIANTS = 100;

/** "S, M , L,,M" → ["S", "M", "L"] (trimmed, empty and repeated values dropped, case-insensitively). */
export function splitValues(input: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input.split(",")) {
    const v = raw.trim();
    if (v && !seen.has(v.toLowerCase())) {
      seen.add(v.toLowerCase());
      out.push(v);
    }
  }
  return out;
}

/** Options with a name and at least one value. */
export function cleanOptions(drafts: OptionDraft[]): ProductOption[] {
  return drafts
    .map((d) => ({ name: d.name.trim(), values: splitValues(d.values) }))
    .filter((o) => o.name && o.values.length > 0);
}

/** Every combination of option values, in order: [{Size:S,Color:Red}, {Size:S,Color:Blue}, …]. One empty combination when there are no options. */
export function combinations(options: ProductOption[]): Array<Record<string, string>> {
  let combos: Array<Record<string, string>> = [{}];
  for (const option of options) {
    combos = combos.flatMap((c) => option.values.map((v) => ({ ...c, [option.name]: v })));
  }
  return combos;
}

/** "Classic Tee" + {Color: Black, Size: M} → "CLASSIC-TEE-BLACK-M" (A–Z, 0–9 and dashes, ≤ 64 chars). */
export function suggestSku(productName: string, options: Record<string, string>): string {
  const clean = (s: string) =>
    s
      .normalize("NFKD")
      .replace(/[^\w\s-]/g, "")
      .trim()
      .replace(/[\s_]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toUpperCase();
  const base = clean(productName) || "SKU";
  const parts = [base, ...Object.values(options).map(clean).filter(Boolean)];
  return parts.join("-").slice(0, 64).replace(/-+$/, "");
}

const key = (o: Record<string, string>) =>
  Object.entries(o)
    .map(([k, v]) => `${k.toLowerCase()}=${v.toLowerCase()}`)
    .sort()
    .join("|");

/**
 * Rebuilds the variant rows after the options changed, keeping what the admin
 * already typed for combinations that still exist.
 */
export function syncVariants(productName: string, options: ProductOption[], previous: VariantDraft[]): VariantDraft[] {
  const byKey = new Map(previous.map((v) => [key(v.options), v]));
  return combinations(options).map((combo) => {
    const kept = byKey.get(key(combo));
    return kept ? { ...kept, options: combo } : { options: combo, sku: suggestSku(productName, combo), price: "", compareAt: "", stock: "0" };
  });
}

export type ProductDraft = {
  name: string;
  brand: string;
  /** This colourway's colour, e.g. "White". */
  colour: string;
  /** Set when creating another colour of an existing product (same style group). */
  colourOf?: string;
  slug: string;
  description: string;
  categoryId: string;
  isActive: boolean;
  /** Photos, each optionally tagged with a colour value (see lib/photos). */
  images: Image[];
  options: OptionDraft[];
  variants: VariantDraft[];
};

export type CreateProductBody = {
  name: string;
  brand: string;
  colour: string;
  colourOf?: string;
  slug?: string;
  description: string;
  categoryId: string | null;
  isActive: boolean;
  images: Array<{ url: string; alt: string; optionValue: string | null }>;
  options: ProductOption[];
  variants: Array<{
    sku: string;
    priceCents: number;
    compareAtPriceCents: number | null;
    initialStock: number;
    options: Record<string, string>;
  }>;
};

/**
 * Validates what the browser can check (required fields, money and stock
 * formats) and builds the request body. Everything else (slug and SKU
 * uniqueness, option rules) is the API's job; its field errors are shown too.
 * Error keys use the API's paths ("variants.0.priceCents") so both kinds of
 * error appear in the same place.
 */
export function buildCreateProductBody(draft: ProductDraft): { body: CreateProductBody } | { errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const name = draft.name.trim();
  if (!name) errors.name = "Enter a product name.";

  const options = cleanOptions(draft.options);
  if (options.length > MAX_OPTIONS) errors.options = `At most ${MAX_OPTIONS} option types.`;
  if (draft.variants.length === 0) errors.variants = "A product needs at least one variant.";
  if (draft.variants.length > MAX_VARIANTS) errors.variants = `At most ${MAX_VARIANTS} variants; remove some option values.`;

  const variants: CreateProductBody["variants"] = [];
  draft.variants.forEach((v, i) => {
    const price = parseDollars(v.price);
    if (price === null) errors[`variants.${i}.priceCents`] = "Enter a price like 19.99.";
    let compareAt: number | null = null;
    if (v.compareAt.trim()) {
      compareAt = parseDollars(v.compareAt);
      if (compareAt === null) errors[`variants.${i}.compareAtPriceCents`] = "Enter a price like 24.99, or leave empty.";
      else if (price !== null && compareAt <= price) errors[`variants.${i}.compareAtPriceCents`] = "Must be higher than the price.";
    }
    const stockText = v.stock.trim() || "0";
    const stock = /^\d{1,7}$/.test(stockText) ? Number(stockText) : null;
    if (stock === null) errors[`variants.${i}.initialStock`] = "Whole number, 0 or more.";
    if (!v.sku.trim()) errors[`variants.${i}.sku`] = "Enter a SKU.";
    variants.push({
      sku: v.sku.trim(),
      priceCents: price ?? 0,
      compareAtPriceCents: compareAt,
      initialStock: stock ?? 0,
      options: v.options,
    });
  });

  // Colour groups first, in the option's order; photos of a removed colour become shared ones.
  const images = orderPhotos(
    draft.images.map((i) => ({ url: i.url.trim(), alt: i.alt.trim(), optionValue: i.optionValue ?? null })).filter((i) => i.url),
    colourOption(options),
  ).map((i) => ({ url: i.url, alt: i.alt, optionValue: i.optionValue ?? null }));
  images.forEach((img, i) => {
    if (!/^https:\/\/\S+$/.test(img.url) && !/^\/(?!\/)\S*$/.test(img.url)) errors[`images.${i}.url`] = "Use an https:// URL or a path starting with /.";
  });
  if (images.length > 30) errors.images = "At most 30 photos.";

  if (Object.keys(errors).length) return { errors };
  return {
    body: {
      name,
      brand: draft.brand.trim(),
      colour: draft.colour.trim(),
      ...(draft.colourOf ? { colourOf: draft.colourOf } : {}),
      ...(draft.slug.trim() ? { slug: draft.slug.trim().toLowerCase() } : {}),
      description: draft.description.trim(),
      categoryId: draft.categoryId || null,
      isActive: draft.isActive,
      images,
      options,
      variants,
    },
  };
}

/** After a rename, SKUs that still equal the old suggestion follow the new name; SKUs the admin typed are kept. */
export function renameSkus(oldName: string, newName: string, variants: VariantDraft[]): VariantDraft[] {
  return variants.map((v) => (v.sku === suggestSku(oldName, v.options) ? { ...v, sku: suggestSku(newName, v.options) } : v));
}

/** What SKUs are suggested from: the name plus the colour ("Classic Tee White" → CLASSIC-TEE-WHITE-M). */
export function skuBase(d: Pick<ProductDraft, "name" | "colour">): string {
  return [d.name.trim(), d.colour.trim()].filter(Boolean).join(" ");
}

/**
 * The form for "Add another colour" of `source`: same brand, name, text,
 * category, sizes and prices; the admin adds the colour, its photos and its
 * stock (starts at 0).
 */
export function draftForNewColour(source: AdminProduct): ProductDraft {
  const options: OptionDraft[] = source.options.map((o) => ({ name: o.name, values: o.values.join(", ") }));
  const base = { name: source.name, colour: "" };
  const variants = syncVariants(skuBase(base), cleanOptions(options), []).map((v) => {
    const match = source.variants.find((sv) => sv.isActive && Object.entries(v.options).every(([k, val]) => sv.options[k] === val));
    return match ? { ...v, price: centsToInput(match.priceCents), compareAt: centsToInput(match.compareAtPriceCents) } : v;
  });
  return {
    name: source.name,
    brand: source.brand,
    colour: "",
    colourOf: source.id,
    slug: "",
    description: source.description,
    categoryId: source.category?.id ?? "",
    isActive: source.isActive,
    images: [],
    options,
    variants,
  };
}
