import type { Db, Prisma, PrismaClient } from "../../common/db/prisma.js";
import { assertTransitions, STATUS_TIMESTAMP, type OrderStatus, type StatusActor } from "./order-state.js";
import type { AdminListOrdersQuery } from "./orders.schemas.js";
import type { AdminOrderSummary, OrderItemView, OrderSummary, ShippingAddress, Totals } from "./orders.types.js";

export type NewOrder = Totals & {
  orderNumber: string;
  userId: string | null;
  email: string;
  currency: string;
  shippingAddress: ShippingAddress;
  phone: string | null;
  guestAccessTokenHash: string | null;
  /** From the app clock, like every later status change, so the timeline is ordered consistently. */
  createdAt: Date;
  reservationExpiresAt: Date;
  items: OrderItemView[];
};

export type TransitionRequest = {
  orderId: string;
  from: readonly OrderStatus[];
  to: OrderStatus;
  actor: StatusActor;
  actorUserId?: string | null;
  note?: string | null;
  now: Date;
  /** Extra condition on reservation_expires_at, e.g. "still valid" for capture, "passed" for expiry. */
  reservation?: { expiredAt: Date } | { validAt: Date };
};

export type TransitionResult = { moved: true; from: OrderStatus } | { moved: false; current: OrderStatus | null };

const fullInclude = {
  items: { orderBy: { productName: "asc" } },
  statusHistory: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
} satisfies Prisma.OrderInclude;

export type OrderRecord = Prisma.OrderGetPayload<{ include: typeof fullInclude }>;

export interface OrderRepository {
  create(order: NewOrder, actor: StatusActor, actorUserId: string | null, tx: Db): Promise<string>;
  findByNumber(orderNumber: string, db?: Db): Promise<OrderRecord | null>;
  findById(id: string, db?: Db): Promise<OrderRecord | null>;
  /**
   * The ONLY way an order's status changes: lock the row (SELECT … FOR UPDATE),
   * check the status (and reservation time), update, and write a history row.
   * When the order is not in an allowed state nothing is written and the
   * current status is returned.
   */
  transition(req: TransitionRequest, tx: Db): Promise<TransitionResult>;
  /** The order's lines as stock lines (variant, quantity). */
  findStockLines(orderId: string, tx: Db): Promise<Array<{ variantId: string; quantity: number }>>;
  setGuestAccessHash(orderId: string, hash: string, tx?: Db): Promise<void>;
  flagForReview(orderId: string, reason: string, tx: Db): Promise<void>;
  listForUser(userId: string, page: number, limit: number): Promise<{ items: OrderSummary[]; hasMore: boolean }>;
  listAdmin(query: AdminListOrdersQuery): Promise<{ items: AdminOrderSummary[]; hasMore: boolean }>;
  /** PENDING_PAYMENT orders whose reservation ended before `now` (oldest first). */
  findExpiredIds(now: Date, limit: number): Promise<string[]>;
}

const summarySelect = {
  id: true,
  orderNumber: true,
  status: true,
  currency: true,
  totalCents: true,
  createdAt: true,
  email: true,
  userId: true,
  needsReview: true,
  items: { select: { quantity: true } },
} satisfies Prisma.OrderSelect;

type SummaryRow = Prisma.OrderGetPayload<{ select: typeof summarySelect }>;

const toSummary = (o: SummaryRow): OrderSummary => ({
  orderNumber: o.orderNumber,
  status: o.status,
  currency: o.currency,
  totalCents: o.totalCents,
  itemCount: o.items.reduce((n, i) => n + i.quantity, 0),
  createdAt: o.createdAt,
});

export class PrismaOrderRepository implements OrderRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async create(order: NewOrder, actor: StatusActor, actorUserId: string | null, tx: Db): Promise<string> {
    const a = order.shippingAddress;
    const created = await tx.order.create({
      data: {
        orderNumber: order.orderNumber,
        userId: order.userId,
        email: order.email,
        currency: order.currency,
        subtotalCents: order.subtotalCents,
        shippingCents: order.shippingCents,
        taxCents: order.taxCents,
        totalCents: order.totalCents,
        shipName: a.name,
        shipLine1: a.line1,
        shipLine2: a.line2,
        shipCity: a.city,
        shipRegion: a.region,
        shipPostalCode: a.postalCode,
        shipCountry: a.country,
        phone: order.phone,
        guestAccessTokenHash: order.guestAccessTokenHash,
        reservationExpiresAt: order.reservationExpiresAt,
        createdAt: order.createdAt,
        items: { createMany: { data: order.items } },
        statusHistory: { create: { fromStatus: null, toStatus: "PENDING_PAYMENT", actor, actorUserId, createdAt: order.createdAt } },
      },
      select: { id: true },
    });
    return created.id;
  }

  findByNumber(orderNumber: string, db: Db = this.prisma): Promise<OrderRecord | null> {
    return db.order.findUnique({ where: { orderNumber }, include: fullInclude });
  }

  findById(id: string, db: Db = this.prisma): Promise<OrderRecord | null> {
    return db.order.findUnique({ where: { id }, include: fullInclude });
  }

  async transition(req: TransitionRequest, tx: Db): Promise<TransitionResult> {
    assertTransitions(req.from, req.to);
    // Lock the row, then decide. A competing move (cancel vs expiry, expiry vs
    // capture) waits here and then sees the committed new status, so exactly
    // one of them wins.
    const rows = await tx.$queryRaw<Array<{ status: OrderStatus; reservation_expires_at: Date }>>`
      SELECT status, reservation_expires_at FROM orders WHERE id = ${req.orderId}::uuid FOR UPDATE`;
    const row = rows[0];
    if (!row) return { moved: false, current: null };
    const reservationOk =
      req.reservation === undefined ||
      ("expiredAt" in req.reservation
        ? row.reservation_expires_at.getTime() <= req.reservation.expiredAt.getTime()
        : row.reservation_expires_at.getTime() > req.reservation.validAt.getTime());
    if (!req.from.includes(row.status) || !reservationOk) return { moved: false, current: row.status };

    const stamp = STATUS_TIMESTAMP[req.to];
    await tx.order.update({
      where: { id: req.orderId },
      data: { status: req.to, ...(stamp ? { [stamp]: req.now } : {}) },
    });
    await tx.orderStatusHistory.create({
      data: {
        orderId: req.orderId,
        fromStatus: row.status,
        toStatus: req.to,
        actor: req.actor,
        actorUserId: req.actorUserId ?? null,
        note: req.note ?? null,
        createdAt: req.now,
      },
    });
    return { moved: true, from: row.status };
  }

  findStockLines(orderId: string, tx: Db) {
    return tx.orderItem.findMany({ where: { orderId }, select: { variantId: true, quantity: true } });
  }

  async setGuestAccessHash(orderId: string, hash: string, db: Db = this.prisma): Promise<void> {
    await db.order.update({ where: { id: orderId }, data: { guestAccessTokenHash: hash } });
  }

  async flagForReview(orderId: string, reason: string, tx: Db): Promise<void> {
    await tx.order.update({ where: { id: orderId }, data: { needsReview: true, reviewReason: reason.slice(0, 500) } });
  }

  async listForUser(userId: string, page: number, limit: number) {
    const rows = await this.prisma.order.findMany({
      where: { userId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * limit,
      take: limit + 1,
      select: summarySelect,
    });
    return { items: rows.slice(0, limit).map(toSummary), hasMore: rows.length > limit };
  }

  async listAdmin(q: AdminListOrdersQuery) {
    const rows = await this.prisma.order.findMany({
      where: {
        ...(q.status ? { status: q.status } : {}),
        ...(q.needsReview !== undefined ? { needsReview: q.needsReview } : {}),
        ...(q.email ? { email: q.email } : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (q.page - 1) * q.limit,
      take: q.limit + 1,
      select: summarySelect,
    });
    return {
      items: rows.slice(0, q.limit).map((o) => ({
        ...toSummary(o),
        id: o.id,
        email: o.email,
        isGuest: o.userId === null,
        needsReview: o.needsReview,
      })),
      hasMore: rows.length > q.limit,
    };
  }

  async findExpiredIds(now: Date, limit: number): Promise<string[]> {
    const rows = await this.prisma.order.findMany({
      where: { status: "PENDING_PAYMENT", reservationExpiresAt: { lte: now } },
      orderBy: { reservationExpiresAt: "asc" },
      take: limit,
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }
}
