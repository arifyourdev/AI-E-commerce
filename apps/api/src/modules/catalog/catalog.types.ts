// Shapes returned by the catalog API. Prices are integer cents (single
// currency, USD; assumption A-M2-1). Nothing here exposes stock counts to
// the public: only inStock / lowStock flags.

export type CategoryRef = { id: string; slug: string; name: string };

export type CategoryNode = CategoryRef & { position: number; children: Array<CategoryRef & { position: number }> };

/** `optionValue`: the option value the photo shows (e.g. "Red"), or null for any. */
export type Image = { url: string; alt: string; optionValue: string | null };

export type PriceRange = { minCents: number; maxCents: number };

/**
 * One colour of a style: each colour is its own product with its own URL, so
 * the product page links to its siblings ("More colours"), like most fashion
 * stores. `image` is the sibling's first photo (its thumbnail).
 */
export type ColourLink = { id: string; slug: string; colour: string; image: Image | null };

/** One row of a product listing. */
export type ProductSummary = {
  id: string;
  slug: string;
  name: string;
  brand: string;
  colour: string;
  category: Omit<CategoryRef, "id"> | null;
  priceRange: PriceRange;
  image: Image | null;
  inStock: boolean;
};

export type ProductPage = {
  items: ProductSummary[];
  page: number;
  limit: number;
  hasMore: boolean;
};

export type ProductOptionView = { name: string; values: string[] };

/** Public variant without stock (this part is cached). */
export type PublicVariantBase = {
  id: string;
  sku: string;
  options: Record<string, string>;
  priceCents: number;
  compareAtPriceCents: number | null;
};

export type PublicVariant = PublicVariantBase & { inStock: boolean; lowStock: boolean };

/** Public product detail without stock (this part is cached). */
export type PublicProductBase = {
  id: string;
  slug: string;
  name: string;
  brand: string;
  colour: string;
  description: string;
  category: CategoryRef | null;
  images: Image[];
  /** Every colour of this style, this product included, oldest first. Empty when the product has no other colours. */
  colours: ColourLink[];
  options: ProductOptionView[];
  priceRange: PriceRange;
  variants: PublicVariantBase[];
};

export type PublicProduct = Omit<PublicProductBase, "variants"> & { variants: PublicVariant[] };

/** Admin view: everything, including inactive variants and exact stock. */
export type AdminVariant = PublicVariantBase & {
  isActive: boolean;
  stockOnHand: number;
  stockReserved: number;
  available: number;
  lowStockThreshold: number;
};

export type AdminProduct = Omit<PublicProductBase, "variants" | "priceRange" | "colours"> & {
  groupId: string | null;
  /** Colours of the style, hidden ones included (not deleted ones). */
  colours: Array<ColourLink & { isActive: boolean }>;
  isActive: boolean;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
  priceRange: PriceRange | null;
  variants: AdminVariant[];
};

export type AdminProductSummary = Omit<ProductSummary, "priceRange"> & {
  priceRange: PriceRange | null;
  isActive: boolean;
  deletedAt: string | null;
  createdAt: string;
};

export type AdminProductPage = Omit<ProductPage, "items"> & { items: AdminProductSummary[] };

export type VariantStock = { id: string; available: number; lowStockThreshold: number };
