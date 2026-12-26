import type { MetadataRoute } from "next";
import { getCategories, getProducts } from "@/lib/catalog";
import { absoluteUrl } from "@/lib/config";
import type { CategoryNode } from "@/lib/types";

// Rebuilt at most once an hour.
export const revalidate = 3600;

const PAGE_LIMIT = 100; // the API's maximum page size
const MAX_PAGES = 100; // the API's maximum page number: up to 10,000 products

function flatten(nodes: CategoryNode[]): CategoryNode[] {
  return nodes.flatMap((n) => [n, ...flatten(n.children ?? [])]);
}

/**
 * Home, every category and every product that is for sale. Search, cart,
 * account and order pages are deliberately left out (they are noindex).
 * A store with more than 10,000 products would split this with generateSitemaps.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const entries: MetadataRoute.Sitemap = [
    { url: absoluteUrl("/"), changeFrequency: "daily", priority: 1 },
    { url: absoluteUrl("/products"), changeFrequency: "daily", priority: 0.8 },
  ];
  for (const c of flatten(await getCategories())) {
    entries.push({ url: absoluteUrl(`/categories/${c.slug}`), changeFrequency: "weekly", priority: 0.7 });
  }
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await getProducts(`sort=name&limit=${PAGE_LIMIT}&page=${page}`);
    for (const p of res.items) {
      entries.push({ url: absoluteUrl(`/products/${p.slug}`), changeFrequency: "weekly", priority: 0.6 });
    }
    if (!res.hasMore) break;
  }
  return entries;
}
