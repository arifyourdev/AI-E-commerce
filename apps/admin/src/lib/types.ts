/**
 * Response shapes of the admin API, as documented in docs/06–10. Dates arrive
 * as ISO-8601 strings (JSON). This app imports nothing from apps/api: it talks
 * to the API over HTTP only.
 */

export type Role = "CUSTOMER" | "ADMIN";
export type User = { id: string; email: string; name: string; role: Role };
export type Session = { user: User; accessToken: string; expiresIn: number };
export type ApiErrorBody = { error: { code: string; message: string; details?: unknown; requestId?: string } };

export type Page<T> = { items: T[]; page: number; limit: number; hasMore: boolean };

// --- Orders --------------------------------------------------------------------
export const ORDER_STATUSES = [
  "PENDING_PAYMENT",
  "CAPTURING",
  "PAID",
  "FULFILLED",
  "DELIVERED",
  "CANCELLED",
  "EXPIRED",
  "REFUNDED",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
/** The statuses an admin may set (POST /admin/orders/:n/status). */
export type AdminTargetStatus = "FULFILLED" | "DELIVERED" | "CANCELLED";

export type AdminOrderSummary = {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  currency: string;
  totalCents: number;
  itemCount: number;
  createdAt: string;
  email: string;
  isGuest: boolean;
  needsReview: boolean;
};

export type ShippingAddress = {
  name: string;
  line1: string;
  line2: string | null;
  city: string;
  region: string | null;
  postalCode: string;
  country: string;
};

export type OrderItem = {
  variantId: string;
  productId: string;
  productName: string;
  variantLabel: string;
  sku: string;
  unitPriceCents: number;
  quantity: number;
  lineTotalCents: number;
};

export type StatusActor = "CUSTOMER" | "ADMIN" | "SYSTEM" | "PAYMENT_PROVIDER" | string;

export type AdminOrderDetail = {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  email: string;
  currency: string;
  isGuest: boolean;
  userId: string | null;
  needsReview: boolean;
  reviewReason: string | null;
  items: OrderItem[];
  shippingAddress: ShippingAddress;
  phone: string | null;
  subtotalCents: number;
  shippingCents: number;
  taxCents: number;
  totalCents: number;
  reservationExpiresAt: string | null;
  createdAt: string;
  paidAt: string | null;
  fulfilledAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  refundedAt: string | null;
  history: Array<{
    fromStatus: OrderStatus | null;
    toStatus: OrderStatus;
    actor: StatusActor;
    actorUserId: string | null;
    note: string | null;
    at: string;
  }>;
};

// --- Dashboard -----------------------------------------------------------------
export type RevenueWindow = { revenueCents: number; orderCount: number };
export type DashboardKpis = {
  generatedAt: string;
  timezone: string;
  revenue: { today: RevenueWindow; last7Days: RevenueWindow; last30Days: RevenueWindow };
  averageOrderValueCents: number | null;
  ordersByStatus: Record<OrderStatus, number>;
  needsReviewCount: number;
  lowStockCount: number;
};
export type TopProduct = { productId: string; productName: string; productSlug: string; unitsSold: number; revenueCents: number };
export type TopProducts = { generatedAt: string; days: number; items: TopProduct[] };

// --- Catalog -------------------------------------------------------------------
export type CategoryRef = { id: string; slug: string; name: string };
export type CategoryNode = CategoryRef & { position: number; children: Array<CategoryRef & { position: number }> };
/** `optionValue`: the option value the photo shows (e.g. "Red"); null for any. */
export type Image = { url: string; alt: string; optionValue?: string | null };
export type PriceRange = { minCents: number; maxCents: number };
export type ProductOption = { name: string; values: string[] };

export type AdminVariant = {
  id: string;
  sku: string;
  options: Record<string, string>;
  priceCents: number;
  compareAtPriceCents: number | null;
  isActive: boolean;
  stockOnHand: number;
  stockReserved: number;
  available: number;
  lowStockThreshold: number;
};

export type AdminProduct = {
  id: string;
  slug: string;
  name: string;
  brand: string;
  /** This colourway's colour; each colour of a style is its own product. */
  colour: string;
  /** Style group shared by the colours of the same item; null when on its own. */
  groupId: string | null;
  /** Every colour of the style (this product included), hidden ones too. */
  colours: Array<{ id: string; slug: string; colour: string; image: Image | null; isActive: boolean }>;
  description: string;
  category: CategoryRef | null;
  images: Image[];
  options: ProductOption[];
  priceRange: PriceRange | null;
  isActive: boolean;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
  variants: AdminVariant[];
};

export type AdminProductSummary = {
  id: string;
  slug: string;
  name: string;
  category: { slug: string; name: string } | null;
  priceRange: PriceRange | null;
  image: Image | null;
  inStock: boolean;
  isActive: boolean;
  deletedAt: string | null;
  createdAt: string;
};

export type ProductStatusFilter = "active" | "inactive" | "deleted";

// --- Inventory -----------------------------------------------------------------
export type MovementReason = "INITIAL_STOCK" | "RESTOCK" | "ADJUSTMENT" | "SALE" | "REFUND_RESTOCK";
export type AdjustmentReason = "RESTOCK" | "ADJUSTMENT";

export type VariantStock = {
  variantId: string;
  productId: string;
  productName: string;
  sku: string;
  optionSignature: string;
  stockOnHand: number;
  stockReserved: number;
  available: number;
  lowStockThreshold: number;
  lowStock: boolean;
  isActive: boolean;
};

export type Movement = {
  id: string;
  variantId: string;
  delta: number;
  stockAfter: number;
  reason: MovementReason;
  orderId: string | null;
  actorUserId: string | null;
  note: string | null;
  createdAt: string;
};

export type AdjustmentResult = { stock: VariantStock; movement: Movement };

// --- Users ---------------------------------------------------------------------
export type UserSummary = { id: string; email: string; name: string; role: Role; createdAt: string; lockedUntil: string | null };
export type AdminProductPage = Page<AdminProductSummary>;
