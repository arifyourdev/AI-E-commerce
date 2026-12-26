import { HOLDS_RESERVATION } from "./order-state.js";
import type { OrderRecord } from "./orders.repository.js";
import type { AdminOrderDetail, OrderDetail, OrderStatusView } from "./orders.types.js";

function base(o: OrderRecord): Omit<OrderDetail, "timeline"> {
  return {
    orderNumber: o.orderNumber,
    status: o.status,
    email: o.email,
    currency: o.currency,
    isGuest: o.userId === null,
    subtotalCents: o.subtotalCents,
    shippingCents: o.shippingCents,
    taxCents: o.taxCents,
    totalCents: o.totalCents,
    items: o.items.map((i) => ({
      variantId: i.variantId,
      productId: i.productId,
      productName: i.productName,
      variantLabel: i.variantLabel,
      sku: i.sku,
      unitPriceCents: i.unitPriceCents,
      quantity: i.quantity,
      lineTotalCents: i.lineTotalCents,
    })),
    shippingAddress: {
      name: o.shipName,
      line1: o.shipLine1,
      line2: o.shipLine2,
      city: o.shipCity,
      region: o.shipRegion,
      postalCode: o.shipPostalCode,
      country: o.shipCountry,
    },
    phone: o.phone,
    reservationExpiresAt: HOLDS_RESERVATION.includes(o.status) ? o.reservationExpiresAt : null,
    createdAt: o.createdAt,
    paidAt: o.paidAt,
    fulfilledAt: o.fulfilledAt,
    deliveredAt: o.deliveredAt,
    cancelledAt: o.cancelledAt,
    refundedAt: o.refundedAt,
  };
}

/** Buyer view: the timeline shows statuses and times only (no actor IDs or internal notes). */
export function toOrderDetail(o: OrderRecord): OrderDetail {
  return { ...base(o), timeline: o.statusHistory.map((h) => ({ status: h.toStatus, at: h.createdAt })) };
}

export function toAdminOrderDetail(o: OrderRecord): AdminOrderDetail {
  return {
    ...base(o),
    id: o.id,
    userId: o.userId,
    needsReview: o.needsReview,
    reviewReason: o.reviewReason,
    history: o.statusHistory.map((h) => ({
      fromStatus: h.fromStatus,
      toStatus: h.toStatus,
      actor: h.actor,
      actorUserId: h.actorUserId,
      note: h.note,
      at: h.createdAt,
    })),
  };
}

export function toStatusView(o: OrderRecord): OrderStatusView {
  return { orderNumber: o.orderNumber, status: o.status, createdAt: o.createdAt, updatedAt: o.updatedAt };
}
