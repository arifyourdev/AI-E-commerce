/**
 * Who the cart belongs to, as the controller sees the request:
 * - a signed-in user (access token), possibly still carrying a guest cookie
 *   from before they signed in (that guest cart is merged, CART-4);
 * - a guest, with or without a cart_token cookie.
 * `guestToken` is the RAW cookie value; only its SHA-256 hash is ever stored.
 */
export type CartOwner = { kind: "user"; userId: string; guestToken?: string } | { kind: "guest"; guestToken?: string };

/** What the controller must do with the cart_token cookie after the call. */
export type CookieInstruction = { action: "set"; token: string } | { action: "clear" } | null;

/** Product data for one variant, re-read on every view (CART-2: never trusted from the client). */
export type VariantDetails = {
  variantId: string;
  productId: string;
  productSlug: string;
  productName: string;
  sku: string;
  options: Array<{ name: string; value: string }>;
  image: { url: string; alt: string } | null;
  priceCents: number;
  compareAtPriceCents: number | null;
  /** Active variant of an active, not deleted product. */
  sellable: boolean;
};

export type CartItemStatus = "OK" | "INSUFFICIENT_STOCK" | "UNAVAILABLE";

export type CartItemView = {
  variantId: string;
  productId: string;
  productSlug: string;
  productName: string;
  sku: string;
  options: Array<{ name: string; value: string }>;
  image: { url: string; alt: string } | null;
  unitPriceCents: number;
  compareAtPriceCents: number | null;
  quantity: number;
  lineTotalCents: number;
  status: CartItemStatus;
  /** Only when status is INSUFFICIENT_STOCK: the most that can be bought now. */
  availableQuantity?: number;
};

export type CartView = {
  items: CartItemView[];
  /** Sum of quantities. */
  itemCount: number;
  /** Sum of line totals, excluding UNAVAILABLE lines. Final prices are fixed at checkout. */
  subtotalCents: number;
  currency: "USD";
  /** True when the cart has items and every line is OK. */
  canCheckout: boolean;
};

export type CartWarning =
  | { code: "QUANTITY_LIMITED"; variantId: string; requested: number; quantity: number; message: string }
  | { code: "ITEM_REMOVED"; variantId: string; reason: "UNAVAILABLE" | "OUT_OF_STOCK" | "CART_FULL"; message: string };

export type CartResult = { cart: CartView; warnings: CartWarning[]; cookie: CookieInstruction };

export type CartLine = { variantId: string; quantity: number };
