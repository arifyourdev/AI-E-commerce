/** Same rule as the database CHECK constraints on categories.slug and products.slug. */
export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * URL slug from a name: "Crème Brûlée Mug (Large)" → "creme-brulee-mug-large".
 * Accents are removed; anything else that is not a-z or 0-9 becomes a dash.
 * Returns "" when nothing usable is left (for example a name in Chinese);
 * the caller must then ask for an explicit slug.
 */
export function slugify(text: string, maxLength = 200): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "") // combining accents
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength)
    .replace(/-+$/, "");
}

/**
 * Canonical text for a variant's option combination, e.g. "colour=black|size=m".
 * Names and values are trimmed and lower-cased, names sorted, so the same
 * combination always gives the same text. The database has a UNIQUE index on
 * (product_id, option_signature): the same combination cannot exist twice.
 * A product without options has one variant with the signature "".
 */
export function optionSignature(options: Record<string, string>): string {
  return Object.entries(options)
    .map(([name, value]) => [name.trim().toLowerCase(), value.trim().toLowerCase()] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, value]) => `${name}=${value}`)
    .join("|");
}

/** The escape character used with ILIKE … ESCAPE '!' in catalog queries. */
export const LIKE_ESCAPE = "!";

/** Escapes LIKE wildcards so user text matches literally ("100%" finds "100%", not everything). */
export function escapeLike(text: string): string {
  return text.replace(/[!%_]/g, (c) => LIKE_ESCAPE + c);
}
