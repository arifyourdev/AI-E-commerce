import type { Image } from "./types";

export type DetailsDraft = {
  name: string;
  brand: string;
  colour: string;
  slug: string;
  description: string;
  categoryId: string;
  isActive: boolean;
  images: Image[];
};

export type ProductPatch = Partial<{
  name: string;
  brand: string;
  colour: string;
  slug: string;
  description: string;
  categoryId: string | null;
  isActive: boolean;
  images: Image[];
}>;

/**
 * The PATCH body for the product details form: only the fields that changed
 * (the API rejects an empty body). Text is trimmed the same way the API trims
 * it, so whitespace-only edits are not "changes"; image rows with an empty URL
 * are dropped.
 */
export function productChanges(initial: DetailsDraft, draft: DetailsDraft): ProductPatch {
  const out: ProductPatch = {};
  if (draft.name.trim() !== initial.name.trim()) out.name = draft.name.trim();
  if (draft.brand.trim() !== initial.brand.trim()) out.brand = draft.brand.trim();
  if (draft.colour.trim() !== initial.colour.trim()) out.colour = draft.colour.trim();
  if (draft.slug.trim().toLowerCase() !== initial.slug) out.slug = draft.slug.trim().toLowerCase();
  if (draft.description.trim() !== initial.description.trim()) out.description = draft.description.trim();
  if (draft.categoryId !== initial.categoryId) out.categoryId = draft.categoryId || null;
  if (draft.isActive !== initial.isActive) out.isActive = draft.isActive;
  const images = draft.images.map((i) => ({ url: i.url.trim(), alt: i.alt.trim(), optionValue: i.optionValue || null })).filter((i) => i.url);
  const same =
    images.length === initial.images.length &&
    images.every((img, k) => img.url === initial.images[k]?.url && img.alt === initial.images[k]?.alt && img.optionValue === (initial.images[k]?.optionValue || null));
  if (!same) out.images = images;
  return out;
}
