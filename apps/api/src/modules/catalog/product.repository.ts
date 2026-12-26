import { Prisma, type Db } from "../../common/db/prisma.js";
import type { AdminListProductsQuery, ListProductsQuery, ProductSort, UpdateProductInput, UpdateVariantInput } from "./catalog.schemas.js";
import type {
  AdminProduct,
  AdminProductSummary,
  AdminVariant,
  Image,
  ColourLink,
  ProductSummary,
  PublicProductBase,
  VariantStock,
} from "./catalog.types.js";
import { escapeLike, optionSignature } from "./catalog.utils.js";

export type NewProduct = {
  name: string;
  brand: string;
  colour: string;
  groupId: string | null;
  slug: string;
  description: string;
  categoryId: string | null;
  isActive: boolean;
  images: Image[];
};

export type NewVariant = {
  sku: string;
  /** Canonical option name → value (names as defined on the product). */
  options: Record<string, string>;
  optionValueIds: string[];
  priceCents: number;
  compareAtPriceCents: number | null;
  lowStockThreshold: number;
  isActive: boolean;
  initialStock: number;
};

export type ProductOptions = Array<{ id: string; name: string; values: Array<{ id: string; value: string; position: number }> }>;

export type LockedVariant = {
  id: string;
  productId: string;
  priceCents: number;
  compareAtPriceCents: number | null;
};

export interface ProductRepository {
  searchPublic(query: ListProductsQuery & { sort: ProductSort }): Promise<{ items: ProductSummary[]; hasMore: boolean }>;
  searchAdmin(query: AdminListProductsQuery): Promise<{ items: AdminProductSummary[]; hasMore: boolean }>;
  findPublicBySlug(slug: string): Promise<PublicProductBase | null>;
  /** Live stock of a product's active variants (never cached). */
  findVariantStock(productId: string): Promise<VariantStock[]>;
  findAdminById(id: string, db?: Db): Promise<AdminProduct | null>;
  findExistingSkus(skus: string[], db?: Db): Promise<string[]>;
  categoryExists(id: string, db?: Db): Promise<boolean>;
  slugExists(slug: string, db?: Db): Promise<boolean>;
  /** Style group of a not-deleted product; undefined when there is no such product. */
  findGroup(id: string, tx: Db): Promise<{ groupId: string | null } | undefined>;
  setGroup(id: string, groupId: string, tx: Db): Promise<void>;

  create(data: NewProduct, tx: Db): Promise<string>;
  createOption(productId: string, name: string, position: number, values: string[], tx: Db): Promise<ProductOptions[number]>;
  createOptionValue(optionId: string, value: string, position: number, tx: Db): Promise<string>;
  createVariant(productId: string, variant: NewVariant, actorUserId: string, tx: Db): Promise<string>;
  /** Locks the (not deleted) product row for the rest of the transaction; false if it does not exist. */
  lockProduct(id: string, tx: Db): Promise<boolean>;
  findOptions(productId: string, tx: Db): Promise<ProductOptions>;
  countVariants(productId: string, tx: Db): Promise<number>;
  update(id: string, data: Omit<UpdateProductInput, "images">, tx: Db): Promise<void>;
  replaceImages(id: string, images: Image[], tx: Db): Promise<void>;
  softDelete(id: string, now: Date): Promise<boolean>;
  /** Locks the variant row (product not deleted); null if it does not exist. */
  lockVariant(id: string, tx: Db): Promise<LockedVariant | null>;
  updateVariant(id: string, data: UpdateVariantInput, tx: Db): Promise<void>;
  /** Recomputes products.min/max_price_cents from the ACTIVE variants. */
  refreshPriceRange(productId: string, tx: Db): Promise<void>;
}

// --- Listing (raw SQL: trigram search, price-range overlap, stable ordering) --

type SummaryRow = {
  id: string;
  slug: string;
  name: string;
  brand: string;
  colour: string;
  min_price_cents: number | null;
  max_price_cents: number | null;
  category_slug: string | null;
  category_name: string | null;
  image_url: string | null;
  image_alt: string | null;
  in_stock: boolean;
  is_active: boolean;
  deleted_at: Date | null;
  created_at: Date;
};

function orderBy(sort: ProductSort, q: string | undefined): Prisma.Sql {
  switch (sort) {
    case "relevance":
      return Prisma.sql`similarity(p.name, ${q ?? ""}) DESC, p.created_at DESC, p.id`;
    case "price_asc":
      return Prisma.sql`p.min_price_cents ASC NULLS LAST, p.id`;
    case "price_desc":
      return Prisma.sql`p.min_price_cents DESC NULLS LAST, p.id`;
    case "name":
      return Prisma.sql`lower(p.name) ASC, p.id`;
    case "newest":
      return Prisma.sql`p.created_at DESC, p.id DESC`;
  }
}

function summarySql(where: Prisma.Sql[], order: Prisma.Sql, limit: number, offset: number): Prisma.Sql {
  return Prisma.sql`
    SELECT p.id, p.slug, p.name, p.brand, p.colour, p.min_price_cents, p.max_price_cents, p.is_active, p.deleted_at, p.created_at,
           c.slug AS category_slug, c.name AS category_name,
           img.url AS image_url, img.alt AS image_alt,
           EXISTS (
             SELECT 1 FROM product_variants v
             WHERE v.product_id = p.id AND v.is_active AND v.stock_on_hand > v.stock_reserved
           ) AS in_stock
    FROM products p
    LEFT JOIN categories c ON c.id = p.category_id
    LEFT JOIN LATERAL (
      SELECT i.url, i.alt FROM product_images i
      WHERE i.product_id = p.id ORDER BY i.position, i.id LIMIT 1
    ) img ON true
    ${where.length > 0 ? Prisma.sql`WHERE ${Prisma.join(where, " AND ")}` : Prisma.empty}
    ORDER BY ${order}
    LIMIT ${limit + 1} OFFSET ${offset}`;
}

/** Case-insensitive "contains" on the name (products_name_trgm_idx GIN index) or the brand. */
const nameContains = (q: string) => {
  const pattern = `%${escapeLike(q)}%`;
  return Prisma.sql`(p.name ILIKE ${pattern} ESCAPE '!' OR p.brand ILIKE ${pattern} ESCAPE '!' OR p.colour ILIKE ${pattern} ESCAPE '!')`;
};

function toSummary(r: SummaryRow): AdminProductSummary {
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    brand: r.brand,
    colour: r.colour,
    category: r.category_slug && r.category_name ? { slug: r.category_slug, name: r.category_name } : null,
    priceRange:
      r.min_price_cents !== null && r.max_price_cents !== null
        ? { minCents: r.min_price_cents, maxCents: r.max_price_cents }
        : null,
    image: r.image_url !== null ? { url: r.image_url, alt: r.image_alt ?? "", optionValue: null } : null,
    inStock: r.in_stock,
    isActive: r.is_active,
    deletedAt: r.deleted_at?.toISOString() ?? null,
    createdAt: r.created_at.toISOString(),
  };
}

// --- Detail ------------------------------------------------------------------

const detailInclude = (activeVariantsOnly: boolean) =>
  ({
    category: { select: { id: true, slug: true, name: true } },
    images: { orderBy: [{ position: "asc" }, { id: "asc" }], select: { url: true, alt: true, optionValue: true } },
    options: {
      orderBy: [{ position: "asc" }, { name: "asc" }],
      select: {
        id: true,
        name: true,
        values: { orderBy: [{ position: "asc" }, { value: "asc" }], select: { id: true, value: true, position: true } },
      },
    },
    variants: {
      ...(activeVariantsOnly ? { where: { isActive: true } } : {}),
      orderBy: { id: "asc" }, // UUIDv7: creation order
      include: { optionValues: { select: { optionValueId: true } } },
    },
  }) satisfies Prisma.ProductInclude;

type DetailRow = Prisma.ProductGetPayload<{ include: ReturnType<typeof detailInclude> }>;

/** Variant options as { "Size": "M", ... } in the product's option order. */
function variantOptions(row: DetailRow, variant: DetailRow["variants"][number]): Record<string, string> {
  const chosen = new Set(variant.optionValues.map((ov) => ov.optionValueId));
  const result: Record<string, string> = {};
  for (const option of row.options) {
    const value = option.values.find((v) => chosen.has(v.id));
    if (value) result[option.name] = value.value;
  }
  return result;
}

function toBase(row: DetailRow) {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    brand: row.brand,
    colour: row.colour,
    description: row.description,
    category: row.category,
    images: row.images,
  };
}

function toPublic(row: DetailRow, colours: ColourLink[]): PublicProductBase {
  // Only list option values that an active variant actually uses.
  const used = new Set(row.variants.flatMap((v) => v.optionValues.map((ov) => ov.optionValueId)));
  return {
    ...toBase(row),
    colours,
    options: row.options.map((o) => ({ name: o.name, values: o.values.filter((v) => used.has(v.id)).map((v) => v.value) })),
    priceRange: { minCents: row.minPriceCents ?? 0, maxCents: row.maxPriceCents ?? 0 },
    variants: row.variants.map((v) => ({
      id: v.id,
      sku: v.sku,
      options: variantOptions(row, v),
      priceCents: v.priceCents,
      compareAtPriceCents: v.compareAtPriceCents,
    })),
  };
}

function toAdmin(row: DetailRow, colours: AdminProduct["colours"]): AdminProduct {
  return {
    ...toBase(row),
    groupId: row.groupId,
    colours,
    options: row.options.map((o) => ({ name: o.name, values: o.values.map((v) => v.value) })),
    priceRange:
      row.minPriceCents !== null && row.maxPriceCents !== null
        ? { minCents: row.minPriceCents, maxCents: row.maxPriceCents }
        : null,
    isActive: row.isActive,
    deletedAt: row.deletedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    variants: row.variants.map(
      (v): AdminVariant => ({
        id: v.id,
        sku: v.sku,
        options: variantOptions(row, v),
        priceCents: v.priceCents,
        compareAtPriceCents: v.compareAtPriceCents,
        isActive: v.isActive,
        stockOnHand: v.stockOnHand,
        stockReserved: v.stockReserved,
        available: v.stockOnHand - v.stockReserved,
        lowStockThreshold: v.lowStockThreshold,
      }),
    ),
  };
}

// -----------------------------------------------------------------------------

export class PrismaProductRepository implements ProductRepository {
  constructor(private readonly prisma: Db) {}

  async searchPublic(query: ListProductsQuery & { sort: ProductSort }) {
    // Visible = active, not deleted, and at least one active variant (price range set).
    const where = [Prisma.sql`p.is_active AND p.deleted_at IS NULL AND p.min_price_cents IS NOT NULL`];
    if (query.q) where.push(nameContains(query.q));
    if (query.category) {
      // The category itself and its sub-categories.
      where.push(Prisma.sql`p.category_id IN (
        SELECT c2.id FROM categories c2
        WHERE c2.slug = ${query.category}
           OR c2.parent_id = (SELECT c3.id FROM categories c3 WHERE c3.slug = ${query.category}))`);
    }
    // Price filters match products that have SOME variant in the range.
    if (query.minPrice !== undefined) where.push(Prisma.sql`p.max_price_cents >= ${query.minPrice}`);
    if (query.maxPrice !== undefined) where.push(Prisma.sql`p.min_price_cents <= ${query.maxPrice}`);

    const rows = await this.prisma.$queryRaw<SummaryRow[]>(
      summarySql(where, orderBy(query.sort, query.q), query.limit, (query.page - 1) * query.limit),
    );
    const items = rows.slice(0, query.limit).map(toSummary);
    return {
      items: items.map(({ isActive: _a, deletedAt: _d, createdAt: _c, priceRange, ...rest }) => ({
        ...rest,
        priceRange: priceRange ?? { minCents: 0, maxCents: 0 }, // never null here: filtered above
      })),
      hasMore: rows.length > query.limit,
    };
  }

  async searchAdmin(query: AdminListProductsQuery) {
    const where: Prisma.Sql[] = [];
    switch (query.status) {
      case "active":
        where.push(Prisma.sql`p.deleted_at IS NULL AND p.is_active`);
        break;
      case "inactive":
        where.push(Prisma.sql`p.deleted_at IS NULL AND NOT p.is_active`);
        break;
      case "deleted":
        where.push(Prisma.sql`p.deleted_at IS NOT NULL`);
        break;
      default:
        where.push(Prisma.sql`p.deleted_at IS NULL`);
    }
    if (query.q) where.push(nameContains(query.q));
    const rows = await this.prisma.$queryRaw<SummaryRow[]>(
      summarySql(where, orderBy("newest", undefined), query.limit, (query.page - 1) * query.limit),
    );
    return { items: rows.slice(0, query.limit).map(toSummary), hasMore: rows.length > query.limit };
  }

  async findPublicBySlug(slug: string): Promise<PublicProductBase | null> {
    const row = await this.prisma.product.findFirst({
      where: { slug, isActive: true, deletedAt: null, minPriceCents: { not: null } },
      include: detailInclude(true),
    });
    if (!row) return null;
    const siblings = await this.findColours(row.groupId, true);
    // A style with one visible colour shows no "More colours" row.
    return toPublic(row, siblings.length > 1 ? siblings.map(({ isActive: _a, ...link }) => link) : []);
  }

  /** The products of a style group, oldest first: visible ones only, or every not-deleted one for the admin. */
  private async findColours(groupId: string | null, publicOnly: boolean, db: Db = this.prisma): Promise<Array<ColourLink & { isActive: boolean }>> {
    if (!groupId) return [];
    const rows = await db.product.findMany({
      where: { groupId, deletedAt: null, ...(publicOnly ? { isActive: true, minPriceCents: { not: null } } : {}) },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        slug: true,
        colour: true,
        isActive: true,
        images: { orderBy: [{ position: "asc" }, { id: "asc" }], take: 1, select: { url: true, alt: true, optionValue: true } },
      },
    });
    return rows.map((r) => ({ id: r.id, slug: r.slug, colour: r.colour, isActive: r.isActive, image: r.images[0] ?? null }));
  }

  /** Group of a product that is not deleted; undefined when there is no such product. */
  async findGroup(id: string, tx: Db): Promise<{ groupId: string | null } | undefined> {
    const row = await tx.product.findFirst({ where: { id, deletedAt: null }, select: { groupId: true } });
    return row ?? undefined;
  }

  async setGroup(id: string, groupId: string, tx: Db): Promise<void> {
    await tx.product.update({ where: { id }, data: { groupId } });
  }

  async slugExists(slug: string, db: Db = this.prisma): Promise<boolean> {
    return (await db.product.count({ where: { slug } })) > 0;
  }

  async findVariantStock(productId: string): Promise<VariantStock[]> {
    const rows = await this.prisma.productVariant.findMany({
      where: { productId, isActive: true },
      select: { id: true, stockOnHand: true, stockReserved: true, lowStockThreshold: true },
    });
    return rows.map((r) => ({ id: r.id, available: r.stockOnHand - r.stockReserved, lowStockThreshold: r.lowStockThreshold }));
  }

  async findAdminById(id: string, db: Db = this.prisma): Promise<AdminProduct | null> {
    const row = await db.product.findUnique({ where: { id }, include: detailInclude(false) });
    return row ? toAdmin(row, await this.findColours(row.groupId, false, db)) : null;
  }

  async findExistingSkus(skus: string[], db: Db = this.prisma): Promise<string[]> {
    if (skus.length === 0) return [];
    const rows = await db.productVariant.findMany({ where: { sku: { in: skus } }, select: { sku: true } });
    return rows.map((r) => r.sku);
  }

  async categoryExists(id: string, db: Db = this.prisma): Promise<boolean> {
    return (await db.category.count({ where: { id } })) === 1;
  }

  async create(data: NewProduct, tx: Db): Promise<string> {
    const product = await tx.product.create({
      data: {
        name: data.name,
        brand: data.brand,
        colour: data.colour,
        groupId: data.groupId,
        slug: data.slug,
        description: data.description,
        categoryId: data.categoryId,
        isActive: data.isActive,
        images: { create: data.images.map((img, position) => ({ ...img, position })) },
      },
      select: { id: true },
    });
    return product.id;
  }

  async createOption(productId: string, name: string, position: number, values: string[], tx: Db) {
    const option = await tx.productOption.create({
      data: { productId, name, position, values: { create: values.map((value, i) => ({ value, position: i })) } },
      select: { id: true, name: true, values: { select: { id: true, value: true, position: true } } },
    });
    return option;
  }

  async createOptionValue(optionId: string, value: string, position: number, tx: Db): Promise<string> {
    return (await tx.productOptionValue.create({ data: { optionId, value, position }, select: { id: true } })).id;
  }

  async createVariant(productId: string, v: NewVariant, actorUserId: string, tx: Db): Promise<string> {
    const variant = await tx.productVariant.create({
      data: {
        productId,
        sku: v.sku,
        optionSignature: optionSignature(v.options),
        priceCents: v.priceCents,
        compareAtPriceCents: v.compareAtPriceCents,
        stockOnHand: v.initialStock,
        lowStockThreshold: v.lowStockThreshold,
        isActive: v.isActive,
        optionValues: { create: v.optionValueIds.map((optionValueId) => ({ optionValueId })) },
      },
      select: { id: true },
    });
    if (v.initialStock > 0) {
      // Every stock change has an audit row (INV-2), including the first one.
      await tx.inventoryMovement.create({
        data: {
          variantId: variant.id,
          delta: v.initialStock,
          stockAfter: v.initialStock,
          reason: "INITIAL_STOCK",
          actorUserId,
        },
      });
    }
    return variant.id;
  }

  async lockProduct(id: string, tx: Db): Promise<boolean> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM products WHERE id = ${id}::uuid AND deleted_at IS NULL FOR UPDATE`;
    return rows.length === 1;
  }

  findOptions(productId: string, tx: Db): Promise<ProductOptions> {
    return tx.productOption.findMany({
      where: { productId },
      orderBy: { position: "asc" },
      select: { id: true, name: true, values: { orderBy: { position: "asc" }, select: { id: true, value: true, position: true } } },
    });
  }

  countVariants(productId: string, tx: Db): Promise<number> {
    return tx.productVariant.count({ where: { productId } });
  }

  async update(id: string, data: Omit<UpdateProductInput, "images">, tx: Db): Promise<void> {
    await tx.product.update({ where: { id }, data });
  }

  async replaceImages(id: string, images: Image[], tx: Db): Promise<void> {
    await tx.productImage.deleteMany({ where: { productId: id } });
    await tx.productImage.createMany({ data: images.map((img, position) => ({ ...img, productId: id, position })) });
  }

  async softDelete(id: string, now: Date): Promise<boolean> {
    // The row stays: order lines keep pointing at its variants (S-decisions in 03-database-schema.md).
    const result = await this.prisma.product.updateMany({
      where: { id, deletedAt: null },
      data: { deletedAt: now, isActive: false },
    });
    return result.count === 1;
  }

  async lockVariant(id: string, tx: Db): Promise<LockedVariant | null> {
    const rows = await tx.$queryRaw<Array<{ id: string; product_id: string; price_cents: number; compare_at_price_cents: number | null }>>`
      SELECT v.id, v.product_id, v.price_cents, v.compare_at_price_cents
      FROM product_variants v JOIN products p ON p.id = v.product_id
      WHERE v.id = ${id}::uuid AND p.deleted_at IS NULL
      FOR UPDATE OF v`;
    const r = rows[0];
    return r ? { id: r.id, productId: r.product_id, priceCents: r.price_cents, compareAtPriceCents: r.compare_at_price_cents } : null;
  }

  async updateVariant(id: string, data: UpdateVariantInput, tx: Db): Promise<void> {
    await tx.productVariant.update({ where: { id }, data });
  }

  async refreshPriceRange(productId: string, tx: Db): Promise<void> {
    await tx.$executeRaw`
      UPDATE products p
      SET min_price_cents = r.min_price, max_price_cents = r.max_price, updated_at = now()
      FROM (
        SELECT min(price_cents) AS min_price, max(price_cents) AS max_price
        FROM product_variants WHERE product_id = ${productId}::uuid AND is_active
      ) r
      WHERE p.id = ${productId}::uuid`;
  }
}
