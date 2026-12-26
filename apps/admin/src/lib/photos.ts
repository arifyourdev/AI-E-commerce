import type { Image, ProductOption } from "./types";

/**
 * Product photos grouped by colour: each colour value has its own photos
 * (white T-shirt photos for "White", red ones for "Red"); photos without a
 * colour are shown for every colour. The store uses this to show colour
 * thumbnails and switch photos when a buyer picks a colour.
 */

/** The API's limit per product. */
export const MAX_PHOTOS = 30;

const COLOUR_NAME = /^colou?rs?$/i;

/** The product's colour option (named Colour, Color, Colours or Colors), if any. */
export function colourOption(options: ProductOption[]): ProductOption | undefined {
  return options.find((o) => COLOUR_NAME.test(o.name.trim()) && o.values.length > 0);
}

/** The colour a photo belongs to: one of the option's values, or null ("all colours"). */
export function photoColour(image: Image, colour: ProductOption | undefined): string | null {
  return colour && image.optionValue && colour.values.includes(image.optionValue) ? image.optionValue : null;
}

export type PhotoGroup = { value: string | null; items: Array<{ image: Image; index: number }> };

/** One group per colour value (in the option's order), then the "all colours" group. */
export function photoGroups(images: Image[], colour: ProductOption | undefined): PhotoGroup[] {
  const values: Array<string | null> = [...(colour?.values ?? []), null];
  return values.map((value) => ({
    value,
    items: images.map((image, index) => ({ image, index })).filter(({ image }) => photoColour(image, colour) === value),
  }));
}

/**
 * The list to save: colour groups in the option's order, then the shared
 * photos (so the first colour's first photo is the product's main photo).
 * A photo whose colour no longer exists becomes a shared photo.
 */
export function orderPhotos(images: Image[], colour: ProductOption | undefined): Image[] {
  return photoGroups(images, colour).flatMap((g) => g.items.map(({ image }) => ({ ...image, optionValue: g.value })));
}

/** Moves a photo one place earlier (-1) or later (+1) within its colour group. */
export function movePhoto(images: Image[], index: number, direction: -1 | 1, colour: ProductOption | undefined): Image[] {
  const photo = images[index];
  if (!photo) return images;
  const group = photoColour(photo, colour);
  const same = images.map((img, i) => ({ img, i })).filter(({ img }) => photoColour(img, colour) === group).map(({ i }) => i);
  const target = same[same.indexOf(index) + direction];
  if (target === undefined) return images;
  const out = [...images];
  [out[index], out[target]] = [out[target]!, out[index]!];
  return out;
}
