import { notFound } from "next/navigation";
import { API_INTERNAL_URL, CATALOG_REVALIDATE_SECONDS } from "./config";
import type { CategoryNode, ProductDetail, ProductPage } from "./types";

/**
 * Server-side reads of the public catalog, used while rendering pages.
 * Responses are kept in Next's data cache for 60 s (the API also caches them in
 * Redis), so a busy product page costs one API call per minute, not one per
 * visitor. These functions run only on the server: they use the internal API
 * address, which the browser never sees.
 */

export class CatalogUnavailableError extends Error {
  constructor(path: string, status: number) {
    super(`Catalog request ${path} failed with HTTP ${status}`);
    this.name = "CatalogUnavailableError";
  }
}

async function getJson<T>(path: string, tags: string[]): Promise<T | null> {
  const res = await fetch(`${API_INTERNAL_URL}/api/v1${path}`, {
    headers: { Accept: "application/json" },
    next: { revalidate: CATALOG_REVALIDATE_SECONDS, tags },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new CatalogUnavailableError(path, res.status);
  return (await res.json()) as T;
}

export async function getCategories(): Promise<CategoryNode[]> {
  const body = await getJson<{ categories: CategoryNode[] }>("/categories", ["catalog", "categories"]);
  return body?.categories ?? [];
}

/** Finds a category anywhere in the tree, with its parent chain (for breadcrumbs). */
export function findCategory(tree: CategoryNode[], slug: string, parents: CategoryNode[] = []): { node: CategoryNode; parents: CategoryNode[] } | undefined {
  for (const node of tree) {
    if (node.slug === slug) return { node, parents };
    const inChild = findCategory(node.children ?? [], slug, [...parents, node]);
    if (inChild) return inChild;
  }
  return undefined;
}

export async function getProducts(query: string): Promise<ProductPage> {
  const body = await getJson<ProductPage>(`/products?${query}`, ["catalog", "products"]);
  return body ?? { items: [], page: 1, limit: 0, hasMore: false };
}

/** The product, or the Next.js 404 page if it does not exist or is not for sale. */
export async function getProductOr404(slug: string): Promise<ProductDetail> {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 140) notFound();
  const body = await getJson<{ product: ProductDetail }>(`/products/${encodeURIComponent(slug)}`, ["catalog", `product:${slug}`]);
  if (!body) notFound();
  return body.product;
}
