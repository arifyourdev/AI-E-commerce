import type { Image, ProductOption, Variant } from "./types";

/** The buyer's current choice: option name → value (e.g. { Size: "M", Colour: "Black" }). */
export type Selection = Record<string, string>;

/** "available": a variant with this value exists and is in stock; "sold-out": exists but no stock; "none": no such combination. */
export type ValueState = "available" | "sold-out" | "none";

/** The variant matching every option in the selection, if the selection is complete. */
export function findVariant(options: ProductOption[], variants: Variant[], selection: Selection): Variant | undefined {
  if (options.some((o) => !selection[o.name])) return undefined;
  return variants.find((v) => options.every((o) => v.options[o.name] === selection[o.name]));
}

/**
 * Initial choice: the first in-stock variant (or the first variant if all are
 * sold out), so the page opens on something the buyer can actually add.
 */
export function initialSelection(options: ProductOption[], variants: Variant[]): Selection {
  const start = variants.find((v) => v.inStock) ?? variants[0];
  if (!start) return {};
  return Object.fromEntries(options.map((o) => [o.name, start.options[o.name] ?? ""]).filter(([, v]) => v));
}

/**
 * What picking `value` for `optionName` would give, keeping the other choices.
 * Used to grey out combinations that do not exist and mark sold-out ones.
 */
export function valueState(options: ProductOption[], variants: Variant[], selection: Selection, optionName: string, value: string): ValueState {
  const candidate = { ...selection, [optionName]: value };
  const matches = variants.filter((v) =>
    options.every((o) => candidate[o.name] === undefined || candidate[o.name] === "" || v.options[o.name] === candidate[o.name]),
  );
  if (matches.length === 0) return "none";
  return matches.some((v) => v.inStock) ? "available" : "sold-out";
}

/**
 * Picks a value; if the new combination does not exist, the other options are
 * moved to the first existing variant with that value (in stock preferred),
 * so the buyer is never left on an impossible combination.
 */
export function selectValue(options: ProductOption[], variants: Variant[], selection: Selection, optionName: string, value: string): Selection {
  const next = { ...selection, [optionName]: value };
  if (findVariant(options, variants, next)) return next;
  const withValue = variants.filter((v) => v.options[optionName] === value);
  const fallback = withValue.find((v) => v.inStock) ?? withValue[0];
  return fallback ? Object.fromEntries(options.map((o) => [o.name, fallback.options[o.name] ?? ""])) : next;
}

/**
 * State of a value across ALL variants, ignoring the other choices: for the
 * colour row, where picking a colour moves the size to one that exists
 * (selectValue), so a colour is only off when no variant has it at all.
 */
export function valueStateAny(variants: Variant[], optionName: string, value: string): ValueState {
  const matches = variants.filter((v) => v.options[optionName] === value);
  if (matches.length === 0) return "none";
  return matches.some((v) => v.inStock) ? "available" : "sold-out";
}

/** The variant the buyer gets by picking `value` (same rule as selectValue). */
export function variantForValue(options: ProductOption[], variants: Variant[], selection: Selection, optionName: string, value: string): Variant | undefined {
  return findVariant(options, variants, selectValue(options, variants, selection, optionName, value));
}

const COLOUR_NAME = /^colou?rs?$/i;

/**
 * The option shown as photo thumbnails ("More colours"): the option whose
 * values are tagged on the photos, else an option named Colour/Color.
 */
export function visualOption(options: ProductOption[], images: Image[]): ProductOption | undefined {
  const tagged = new Set(images.map((i) => i.optionValue).filter(Boolean));
  return options.find((o) => o.values.some((v) => tagged.has(v))) ?? options.find((o) => COLOUR_NAME.test(o.name.trim()));
}

/**
 * Photos for the chosen value: the ones tagged with it, then the untagged
 * ones. Falls back to every photo when that would leave nothing to show.
 */
export function imagesForValue(images: Image[], value: string | undefined): Image[] {
  if (!value) return images;
  const own = images.filter((i) => i.optionValue === value);
  const shared = images.filter((i) => !i.optionValue);
  const result = [...own, ...shared];
  return result.length ? result : images;
}

/** First photo tagged with the value, for its thumbnail. */
export function thumbnailFor(images: Image[], value: string): Image | undefined {
  return images.find((i) => i.optionValue === value);
}

/** 1999 vs 2999 → 33 (whole percent off), or null when not discounted. */
export function percentOff(priceCents: number, compareAtCents: number | null): number | null {
  if (compareAtCents === null || compareAtCents <= priceCents || compareAtCents <= 0) return null;
  const pct = Math.round((1 - priceCents / compareAtCents) * 100);
  return pct > 0 ? pct : null;
}
