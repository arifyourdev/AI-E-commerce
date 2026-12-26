import type { OrderStatus, StatusActor } from "./order-state.js";

export type ShippingAddress = {
  name: string;
  line1: string;
  line2: string | null;
  city: string;
  region: string | null;
  postalCode: string;
  /** ISO 3166-1 alpha-2, upper case. */
  country: string;
};

export type OrderItemView = {
  variantId: string;
  productId: string;
  productName: string;
  /** e.g. "M / Black"; empty for a product's default variant. */
  variantLabel: string;
  sku: string;
  unitPriceCents: number;
  quantity: number;
  lineTotalCents: number;
};

export type Totals = { subtotalCents: number; shippingCents: number; taxCents: number; totalCents: number };

/** What the buyer (customer or guest with the access cookie) sees. */
export type OrderDetail = Totals & {
  orderNumber: string;
  status: OrderStatus;
  email: string;
  currency: string;
  isGuest: boolean;
  items: OrderItemView[];
  shippingAddress: ShippingAddress;
  phone: string | null;
  /** Until when an unpaid order holds its stock; null once that no longer applies. */
  reservationExpiresAt: Date | null;
  createdAt: Date;
  paidAt: Date | null;
  fulfilledAt: Date | null;
  deliveredAt: Date | null;
  cancelledAt: Date | null;
  refundedAt: Date | null;
  timeline: Array<{ status: OrderStatus; at: Date }>;
};

export type AdminOrderDetail = Omit<OrderDetail, "timeline"> & {
  id: string;
  userId: string | null;
  needsReview: boolean;
  reviewReason: string | null;
  history: Array<{
    fromStatus: OrderStatus | null;
    toStatus: OrderStatus;
    actor: StatusActor;
    actorUserId: string | null;
    note: string | null;
    at: Date;
  }>;
};

export type OrderSummary = {
  orderNumber: string;
  status: OrderStatus;
  currency: string;
  totalCents: number;
  itemCount: number;
  createdAt: Date;
};

export type AdminOrderSummary = OrderSummary & { id: string; email: string; isGuest: boolean; needsReview: boolean };

/** ORD-7: guest lookup by number + email shows status only. */
export type OrderStatusView = { orderNumber: string; status: OrderStatus; createdAt: Date; updatedAt: Date };

export type Page<T> = { items: T[]; page: number; limit: number; hasMore: boolean };

/** Who is looking at an order through the public endpoints. */
export type OrderViewer = {
  userId?: string;
  /** Raw value of the order_access cookie (guest orders). */
  guestAccessToken?: string;
};
