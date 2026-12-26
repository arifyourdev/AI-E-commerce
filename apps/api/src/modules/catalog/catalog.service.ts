import { NotFoundError } from "../../common/errors/index.js";
import { CATALOG_TTL_SECONDS, CatalogCache } from "./catalog.cache.js";
import type { ListProductsQuery } from "./catalog.schemas.js";
import type { CategoryNode, ProductPage, PublicProduct } from "./catalog.types.js";
import type { CategoryRepository } from "./category.repository.js";
import type { ProductRepository } from "./product.repository.js";

/**
 * Public, read-only catalog: categories, listings, product detail.
 * Everything except stock goes through the Redis cache.
 */
export class CatalogService {
  constructor(
    private readonly deps: { categories: CategoryRepository; products: ProductRepository; cache: CatalogCache },
  ) {}

  /** Category tree, one level deep, ordered by position then name. */
  listCategories(): Promise<CategoryNode[]> {
    return this.deps.cache.read("categories", CATALOG_TTL_SECONDS.categories, async () => {
      const all = await this.deps.categories.listAll();
      const ref = (c: (typeof all)[number]) => ({ id: c.id, slug: c.slug, name: c.name, position: c.position });
      return all
        .filter((c) => c.parentId === null)
        .map((top) => ({ ...ref(top), children: all.filter((c) => c.parentId === top.id).map(ref) }));
    });
  }

  listProducts(query: ListProductsQuery): Promise<ProductPage> {
    const normalised = {
      ...query,
      q: query.q?.toLowerCase(), // search is case-insensitive: one cache entry for "Mug" and "mug"
      sort: query.sort ?? (query.q ? "relevance" : "newest"),
    } as const;
    return this.deps.cache.read(`list:${CatalogCache.hashQuery(normalised)}`, CATALOG_TTL_SECONDS.list, async () => {
      const { items, hasMore } = await this.deps.products.searchPublic(normalised);
      return { items, page: query.page, limit: query.limit, hasMore };
    });
  }

  /**
   * Product detail. The product itself comes from the cache; stock is read
   * live from Postgres on every request (one indexed query), so the
   * in-stock badges are never stale.
   */
  async getProduct(slug: string): Promise<PublicProduct> {
    const base = await this.deps.cache.read(`product:${slug}`, CATALOG_TTL_SECONDS.product, () =>
      this.deps.products.findPublicBySlug(slug),
    );
    if (!base) throw new NotFoundError("Product");

    const stock = new Map((await this.deps.products.findVariantStock(base.id)).map((s) => [s.id, s]));
    return {
      ...base,
      variants: base.variants
        .filter((v) => stock.has(v.id)) // deactivated since the entry was cached
        .map((v) => {
          const s = stock.get(v.id)!;
          return { ...v, inStock: s.available > 0, lowStock: s.available > 0 && s.available <= s.lowStockThreshold };
        }),
    };
  }
}
