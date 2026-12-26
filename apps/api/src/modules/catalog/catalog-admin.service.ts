import { randomUUID } from "node:crypto";
import type { Db, TransactionRunner } from "../../common/db/prisma.js";
import { NotFoundError } from "../../common/errors/index.js";
import { mapError } from "../../common/middleware/index.js";
import type { Logger } from "../../common/logger.js";
import type { Clock } from "../../common/time/clock.js";
import type { CatalogCache } from "./catalog.cache.js";
import { catalogRuleErrors as rules, CategoryHasChildrenError, SkuTakenError, toCatalogConflict } from "./catalog.errors.js";
import {
  createProductSchema,
  type AdminListProductsQuery,
  type CreateCategoryInput,
  type CreateProductInput,
  type UpdateCategoryInput,
  type UpdateProductInput,
  type UpdateVariantInput,
  type VariantInput,
} from "./catalog.schemas.js";
import type { AdminProduct, AdminProductPage } from "./catalog.types.js";
import { slugify } from "./catalog.utils.js";
import type { CategoryRecord, CategoryRepository } from "./category.repository.js";
import type { NewVariant, ProductOptions, ProductRepository } from "./product.repository.js";

export type CatalogAdminDeps = {
  categories: CategoryRepository;
  products: ProductRepository;
  cache: CatalogCache;
  transaction: TransactionRunner;
  clock: Clock;
  logger: Logger;
};

const lower = (s: string) => s.trim().toLowerCase();

export type BulkCreateResult =
  | { index: number; ok: true; product: AdminProduct }
  | { index: number; ok: false; error: { code: string; message: string; details?: unknown } };

/**
 * Admin writes to the catalog. Each write runs in one transaction; the cache
 * is invalidated only AFTER the commit, so readers never cache data that is
 * later rolled back.
 */
export class CatalogAdminService {
  constructor(private readonly deps: CatalogAdminDeps) {}

  // --- Categories ------------------------------------------------------------

  async createCategory(input: CreateCategoryInput): Promise<CategoryRecord> {
    const slug = input.slug ?? slugify(input.name, 120);
    if (!slug) throw rules.slugRequired();
    const category = await this.write(async (tx) => {
      await this.deps.categories.lockTree(tx);
      if (input.parentId) await this.assertValidParent(input.parentId, undefined, tx);
      return this.deps.categories.create(
        { name: input.name, slug, parentId: input.parentId ?? null, position: input.position },
        tx,
      );
    });
    this.deps.logger.info({ categoryId: category.id }, "category created");
    return category;
  }

  async updateCategory(id: string, input: UpdateCategoryInput): Promise<CategoryRecord> {
    return this.write(async (tx) => {
      await this.deps.categories.lockTree(tx);
      if (!(await this.deps.categories.findById(id, tx))) throw new NotFoundError("Category");
      if (input.parentId) await this.assertValidParent(input.parentId, id, tx);
      return this.deps.categories.update(id, input, tx);
    });
  }

  async deleteCategory(id: string): Promise<void> {
    await this.write(async (tx) => {
      await this.deps.categories.lockTree(tx);
      if (await this.deps.categories.hasChildren(id, tx)) throw new CategoryHasChildrenError();
      if (!(await this.deps.categories.delete(id, tx))) throw new NotFoundError("Category");
    });
  }

  /** Categories are one level deep (PROD-2). */
  private async assertValidParent(parentId: string, childId: string | undefined, tx: Db) {
    if (parentId === childId) throw rules.categoryTooDeep();
    const parent = await this.deps.categories.findById(parentId, tx);
    if (!parent) throw rules.categoryNotFound();
    if (parent.parentId !== null) throw rules.categoryTooDeep();
    if (childId && (await this.deps.categories.hasChildren(childId, tx))) throw rules.categoryIsParent();
  }

  // --- Products --------------------------------------------------------------

  async listProducts(query: AdminListProductsQuery): Promise<AdminProductPage> {
    const { items, hasMore } = await this.deps.products.searchAdmin(query);
    return { items, page: query.page, limit: query.limit, hasMore };
  }

  async getProduct(id: string): Promise<AdminProduct> {
    const product = await this.deps.products.findAdminById(id);
    if (!product) throw new NotFoundError("Product");
    return product;
  }

  /** Creates the product with its options, variants (with initial stock) and images in one transaction. */
  async createProduct(input: CreateProductInput, actorUserId: string): Promise<AdminProduct> {
    // Like fashion stores: "levis-men-round-neck-tshirt-white", made unique with "-2", "-3"…
    const slug = input.slug ?? (await this.freeSlug(slugify([input.brand, input.name, input.colour].filter(Boolean).join(" "))));
    if (!slug) throw rules.slugRequired();
    await this.assertSkusFree(input.variants.map((v) => v.sku));

    const { products } = this.deps;
    const id = await this.write(async (tx) => {
      if (input.categoryId && !(await products.categoryExists(input.categoryId, tx))) throw rules.categoryNotFound();
      // Another colour of an existing product: join (or start) its style group.
      let groupId: string | null = null;
      if (input.colourOf) {
        const source = await products.findGroup(input.colourOf, tx);
        if (!source) throw rules.colourSourceNotFound();
        groupId = source.groupId ?? randomUUID();
        if (!source.groupId) await products.setGroup(input.colourOf, groupId, tx);
      }
      const productId = await products.create(
        {
          name: input.name,
          brand: input.brand,
          colour: input.colour,
          groupId,
          slug,
          description: input.description,
          categoryId: input.categoryId ?? null,
          isActive: input.isActive,
          images: input.images,
        },
        tx,
      );
      const options: ProductOptions = [];
      for (const [position, option] of input.options.entries()) {
        options.push(await products.createOption(productId, option.name, position, option.values, tx));
      }
      for (const variant of input.variants) {
        // The schema already checked that every variant uses defined values.
        await products.createVariant(productId, resolveVariant(variant, options), actorUserId, tx);
      }
      await products.refreshPriceRange(productId, tx);
      return productId;
    });
    this.deps.logger.info({ productId: id, actorUserId }, "product created");
    return this.getProduct(id);
  }

  /**
   * Creates several products, one after the other. Each one is validated and
   * created in its own transaction, so a product that fails (bad field, SKU or
   * slug taken) is reported in its result and the rest are still created.
   * Results are in request order.
   */
  async bulkCreateProducts(items: ReadonlyArray<unknown>, actorUserId: string): Promise<BulkCreateResult[]> {
    const results: BulkCreateResult[] = [];
    for (const [index, item] of items.entries()) {
      const parsed = createProductSchema.body.safeParse(item);
      if (!parsed.success) {
        results.push({
          index,
          ok: false,
          error: {
            code: "VALIDATION_FAILED",
            message: "The product is invalid.",
            details: parsed.error.issues.map((i) => ({ location: "body", path: i.path.map(String).join("."), message: i.message })),
          },
        });
        continue;
      }
      try {
        results.push({ index, ok: true, product: await this.createProduct(parsed.data, actorUserId) });
      } catch (err) {
        const mapped = mapError(err);
        if (mapped.status >= 500) this.deps.logger.error({ err, index }, "bulk product create failed");
        results.push({
          index,
          ok: false,
          error: { code: mapped.code, message: mapped.message, ...(mapped.details === undefined ? {} : { details: mapped.details }) },
        });
      }
    }
    return results;
  }

  /** `base`, or `base-2`, `base-3`… when taken (empty base: empty). The unique index still decides in a race. */
  private async freeSlug(base: string): Promise<string> {
    if (!base) return base;
    for (let n = 1; n <= 50; n++) {
      const candidate = n === 1 ? base : `${base.slice(0, 200)}-${n}`;
      if (!(await this.deps.products.slugExists(candidate))) return candidate;
    }
    return `${base.slice(0, 200)}-${randomUUID().slice(0, 8)}`;
  }

  async updateProduct(id: string, input: UpdateProductInput): Promise<AdminProduct> {
    const { products } = this.deps;
    await this.write(async (tx) => {
      if (!(await products.lockProduct(id, tx))) throw new NotFoundError("Product");
      if (input.categoryId && !(await products.categoryExists(input.categoryId, tx))) throw rules.categoryNotFound();
      const { images, ...fields } = input;
      if (Object.keys(fields).length > 0) await products.update(id, fields, tx);
      if (images) await products.replaceImages(id, images, tx);
    });
    return this.getProduct(id);
  }

  /** Soft delete: hidden everywhere, kept for order history. */
  async deleteProduct(id: string, actorUserId: string): Promise<void> {
    await this.write(async () => {
      if (!(await this.deps.products.softDelete(id, this.deps.clock.now()))) throw new NotFoundError("Product");
    });
    this.deps.logger.info({ productId: id, actorUserId }, "product deleted");
  }

  // --- Variants --------------------------------------------------------------

  /**
   * Adds a variant. It must give a value for every option of the product; a
   * value that does not exist yet (e.g. a new size "XXL") is added to the option.
   */
  async addVariant(productId: string, input: VariantInput, actorUserId: string): Promise<AdminProduct> {
    await this.assertSkusFree([input.sku]);
    const { products } = this.deps;
    await this.write(async (tx) => {
      // Row lock: two admins adding values to the same option cannot collide.
      if (!(await products.lockProduct(productId, tx))) throw new NotFoundError("Product");
      const options = await products.findOptions(productId, tx);
      if (options.length === 0) throw rules.productHasNoOptions();

      const given = new Map(Object.entries(input.options).map(([name, value]) => [lower(name), value]));
      if (given.size !== options.length || options.some((o) => !given.has(lower(o.name)))) {
        throw rules.variantOptionsMismatch(options.map((o) => o.name));
      }
      for (const option of options) {
        const value = given.get(lower(option.name))!;
        if (!option.values.some((v) => lower(v.value) === lower(value))) {
          const position = Math.max(-1, ...option.values.map((v) => v.position)) + 1;
          const id = await products.createOptionValue(option.id, value, position, tx);
          option.values.push({ id, value, position });
        }
      }
      await products.createVariant(productId, resolveVariant(input, options), actorUserId, tx);
      await products.refreshPriceRange(productId, tx);
    });
    return this.getProduct(productId);
  }

  async updateVariant(id: string, input: UpdateVariantInput): Promise<AdminProduct> {
    const { products } = this.deps;
    const productId = await this.write(async (tx) => {
      // Row lock, so the price / compare-at check below sees the latest values.
      const current = await products.lockVariant(id, tx);
      if (!current) throw new NotFoundError("Variant");
      const price = input.priceCents ?? current.priceCents;
      const compareAt = input.compareAtPriceCents !== undefined ? input.compareAtPriceCents : current.compareAtPriceCents;
      if (compareAt !== null && compareAt <= price) throw rules.compareAtTooLow();

      await products.updateVariant(id, input, tx);
      if (input.priceCents !== undefined || input.isActive !== undefined) {
        await products.refreshPriceRange(current.productId, tx);
      }
      return current.productId;
    });
    return this.getProduct(productId);
  }

  // --- Helpers ---------------------------------------------------------------

  /** Friendly pre-check that names the SKUs; the unique index is the real guard. */
  private async assertSkusFree(skus: string[]): Promise<void> {
    const taken = await this.deps.products.findExistingSkus(skus);
    if (taken.length > 0) throw new SkuTakenError(taken);
  }

  /** Runs a write transaction, maps unique-index violations, then invalidates the cache. */
  private async write<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    let result: T;
    try {
      result = await this.deps.transaction(fn);
    } catch (err) {
      throw toCatalogConflict(err);
    }
    await this.deps.cache.invalidate();
    return result;
  }
}

/** Maps the request's option names/values (any case) to the product's stored ones. */
function resolveVariant(input: VariantInput, options: ProductOptions): NewVariant {
  const given = new Map(Object.entries(input.options).map(([name, value]) => [lower(name), lower(value)]));
  const canonical: Record<string, string> = {};
  const optionValueIds: string[] = [];
  for (const option of options) {
    const wanted = given.get(lower(option.name));
    const value = option.values.find((v) => lower(v.value) === wanted);
    if (!value) throw rules.variantOptionsMismatch(options.map((o) => o.name));
    canonical[option.name] = value.value;
    optionValueIds.push(value.id);
  }
  return {
    sku: input.sku,
    options: canonical,
    optionValueIds,
    priceCents: input.priceCents,
    compareAtPriceCents: input.compareAtPriceCents ?? null,
    lowStockThreshold: input.lowStockThreshold,
    isActive: input.isActive,
    initialStock: input.initialStock,
  };
}
