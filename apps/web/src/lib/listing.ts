/**
 * Product listing URL rules: turns the page's query string into a clean API
 * query, and decides the canonical URL and whether search engines may index it.
 * Invalid values are dropped rather than shown as errors, so an old or edited
 * link still shows a sensible page.
 */

export const SORTS = ["newest", "price_asc", "price_desc", "name", "relevance"] as const;
export type Sort = (typeof SORTS)[number];

export const SORT_LABELS: Record<Sort, string> = {
  relevance: "Best match",
  newest: "Newest",
  price_asc: "Price: low to high",
  price_desc: "Price: high to low",
  name: "Name A–Z",
};

export const PAGE_SIZE = 24;
const MAX_PAGE = 100; // the API's limit
const MAX_DOLLARS = 1_000_000;

export type RawParams = Record<string, string | string[] | undefined>;

export type Listing = {
  q?: string;
  sort?: Sort;
  page: number;
  /** Cents */
  minPrice?: number;
  /** Cents */
  maxPrice?: number;
};

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

function dollarsToCents(v: string | undefined): number | undefined {
  if (v === undefined || v.trim() === "") return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > MAX_DOLLARS) return undefined;
  return Math.round(n * 100);
}

export function parseListing(params: RawParams): Listing {
  const q = first(params.q)?.trim().slice(0, 100);
  const sortRaw = first(params.sort);
  const pageNum = Number(first(params.page));
  const listing: Listing = { page: Number.isInteger(pageNum) && pageNum >= 1 && pageNum <= MAX_PAGE ? pageNum : 1 };
  if (q && q.length >= 2) listing.q = q;
  if (SORTS.includes(sortRaw as Sort) && (sortRaw !== "relevance" || listing.q)) listing.sort = sortRaw as Sort;
  let min = dollarsToCents(first(params.min));
  let max = dollarsToCents(first(params.max));
  if (min !== undefined && max !== undefined && min > max) [min, max] = [max, min];
  if (min !== undefined) listing.minPrice = min;
  if (max !== undefined) listing.maxPrice = max;
  return listing;
}

/** Query string for GET /api/v1/products. */
export function toApiQuery(listing: Listing, category?: string): string {
  const p = new URLSearchParams();
  if (listing.q) p.set("q", listing.q);
  if (category) p.set("category", category);
  if (listing.sort) p.set("sort", listing.sort);
  if (listing.minPrice !== undefined) p.set("minPrice", String(listing.minPrice));
  if (listing.maxPrice !== undefined) p.set("maxPrice", String(listing.maxPrice));
  p.set("page", String(listing.page));
  p.set("limit", String(PAGE_SIZE));
  return p.toString();
}

/** A link to the same listing with some values changed (used by pagination). */
export function listingHref(basePath: string, listing: Listing, change: Partial<Listing> = {}): string {
  const l = { ...listing, ...change };
  const p = new URLSearchParams();
  if (l.q) p.set("q", l.q);
  if (l.sort) p.set("sort", l.sort);
  if (l.minPrice !== undefined) p.set("min", String(l.minPrice / 100));
  if (l.maxPrice !== undefined) p.set("max", String(l.maxPrice / 100));
  if (l.page > 1) p.set("page", String(l.page));
  const qs = p.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

/**
 * SEO policy for listing pages:
 * - search results (q) are not indexed (thin, endless duplicate pages), but links are followed;
 * - sort and price filters do not create new canonical pages: the canonical URL
 *   keeps only the page number, so every filtered view points at the main list;
 * - page 2+ is its own canonical (Google indexes paginated lists page by page).
 */
export function listingSeo(basePath: string, listing: Listing): { canonical: string; index: boolean } {
  return {
    canonical: listing.page > 1 ? `${basePath}?page=${listing.page}` : basePath,
    index: listing.q === undefined,
  };
}

/** Only same-site paths are allowed after sign-in, so ?next= cannot send users to another site. */
export function safeNextPath(next: string | null | undefined, fallback = "/account"): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return fallback;
  return next;
}
