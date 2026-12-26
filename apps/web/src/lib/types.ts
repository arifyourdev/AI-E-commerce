// Response shapes of the API (docs/06, 08, 09 and 05). Only the fields the storefront uses.

/** `optionValue`: the option value the photo shows (e.g. "Red"), null for any. Only on product detail images. */
export type Image = { url: string; alt: string; optionValue?: string | null };
export type PriceRange = { minCents: number; maxCents: number };

export type CategoryNode = { id: string; slug: string; name: string; position: number; children?: CategoryNode[] };

export type ProductSummary = {
  id: string;
  slug: string;
  name: string;
  brand: string;
  colour: string;
  category: { slug: string; name: string } | null;
  priceRange: PriceRange;
  image: Image | null;
  inStock: boolean;
};

export type ProductPage = { items: ProductSummary[]; page: number; limit: number; hasMore: boolean };

export type Variant = {
  id: string;
  sku: string;
  options: Record<string, string>;
  priceCents: number;
  compareAtPriceCents: number | null;
  inStock: boolean;
  lowStock: boolean;
};

export type ProductOption = { name: string; values: string[] };

/** Another colour of the same style: its own product and URL. */
export type ColourLink = { id: string; slug: string; colour: string; image: Image | null };

export type ProductDetail = {
  id: string;
  slug: string;
  name: string;
  brand: string;
  colour: string;
  /** Every colour of the style, this one included; empty when there are no others. */
  colours: ColourLink[];
  description: string | null;
  category: { id: string; slug: string; name: string } | null;
  images: Image[];
  options: ProductOption[];
  priceRange: PriceRange;
  variants: Variant[];
};

export type CartLine = {
  variantId: string;
  productId: string;
  productSlug: string;
  productName: string;
  sku: string;
  options: Array<{ name: string; value: string }>;
  image: Image | null;
  unitPriceCents: number;
  compareAtPriceCents: number | null;
  quantity: number;
  lineTotalCents: number;
  status: "OK" | "INSUFFICIENT_STOCK" | "UNAVAILABLE";
  availableQuantity?: number;
};

export type CartView = {
  items: CartLine[];
  itemCount: number;
  subtotalCents: number;
  currency: string;
  canCheckout: boolean;
};

export type CartWarning = { code: string; variantId: string; message: string };
export type CartResponse = { cart: CartView; warnings: CartWarning[] };

export type OrderStatus =
  | "PENDING_PAYMENT"
  | "CAPTURING"
  | "PAID"
  | "FULFILLED"
  | "DELIVERED"
  | "CANCELLED"
  | "EXPIRED"
  | "REFUNDED";

export type Address = {
  name: string;
  line1: string;
  line2?: string | null;
  city: string;
  region?: string | null;
  postalCode: string;
  country: string;
};

export type Order = {
  orderNumber: string;
  status: OrderStatus;
  email: string;
  currency: string;
  isGuest: boolean;
  subtotalCents: number;
  shippingCents: number;
  taxCents: number;
  totalCents: number;
  items: Array<{
    variantId: string;
    productId: string;
    productName: string;
    variantLabel: string;
    sku: string;
    unitPriceCents: number;
    quantity: number;
    lineTotalCents: number;
  }>;
  shippingAddress: Address;
  phone: string | null;
  reservationExpiresAt: string | null;
  createdAt: string;
  timeline: Array<{ status: OrderStatus; at: string }>;
};

export type OrderSummary = {
  orderNumber: string;
  status: OrderStatus;
  currency: string;
  totalCents: number;
  itemCount: number;
  createdAt: string;
};

export type User = { id: string; email: string; name: string; role: "CUSTOMER" | "ADMIN" };
export type Session = { user: User; accessToken: string; expiresIn: number };

export type ApiErrorBody = {
  error: { code: string; message: string; details?: unknown; requestId?: string };
};
