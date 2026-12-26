import { timingSafeEqual } from "node:crypto";
import { NotFoundError } from "../../common/errors/index.js";
import { sha256Hex } from "../../common/security/tokens.js";
import type { OrderLifecycle } from "./order-lifecycle.service.js";
import { toAdminOrderDetail, toOrderDetail, toStatusView } from "./orders.mappers.js";
import type { OrderRecord, OrderRepository } from "./orders.repository.js";
import type { AdminListOrdersQuery } from "./orders.schemas.js";
import type {
  AdminOrderDetail,
  AdminOrderSummary,
  OrderDetail,
  OrderStatusView,
  OrderSummary,
  OrderViewer,
  Page,
} from "./orders.types.js";

/**
 * Buyer-facing order reads and cancel (ORD-3, ORD-7).
 * An order the viewer may not see is reported as 404, exactly like an order
 * that does not exist, so order numbers cannot be probed.
 */
export class OrderService {
  constructor(
    private readonly orders: OrderRepository,
    private readonly lifecycle: OrderLifecycle,
  ) {}

  async get(orderNumber: string, viewer: OrderViewer): Promise<OrderDetail> {
    return toOrderDetail(await this.findAccessible(orderNumber, viewer));
  }

  async listMine(userId: string, page: number, limit: number): Promise<Page<OrderSummary>> {
    const { items, hasMore } = await this.orders.listForUser(userId, page, limit);
    return { items, page, limit, hasMore };
  }

  /** ORD-3: only while PENDING_PAYMENT (409 INVALID_STATE_TRANSITION otherwise). */
  async cancel(orderNumber: string, viewer: OrderViewer): Promise<OrderDetail> {
    const order = await this.findAccessible(orderNumber, viewer);
    const isOwnerAccount = viewer.userId !== undefined && order.userId === viewer.userId;
    await this.lifecycle.cancel(order.id, {
      actor: isOwnerAccount ? "CUSTOMER" : "GUEST",
      actorUserId: isOwnerAccount ? viewer.userId! : null,
    });
    return this.get(orderNumber, viewer);
  }

  /** ORD-7: order number + email → status only. Wrong email and unknown number look the same. */
  async lookup(orderNumber: string, email: string): Promise<OrderStatusView> {
    const order = await this.orders.findByNumber(orderNumber);
    if (!order || order.email !== email) throw new NotFoundError("Order");
    return toStatusView(order);
  }

  private async findAccessible(orderNumber: string, viewer: OrderViewer): Promise<OrderRecord> {
    const order = await this.orders.findByNumber(orderNumber);
    if (!order || !canView(order, viewer)) throw new NotFoundError("Order");
    return order;
  }
}

export function canView(order: Pick<OrderRecord, "userId" | "guestAccessTokenHash">, viewer: OrderViewer): boolean {
  if (viewer.userId !== undefined && order.userId === viewer.userId) return true;
  if (!order.guestAccessTokenHash || !viewer.guestAccessToken) return false;
  // Constant-time compare of two 64-char hex hashes.
  return timingSafeEqual(Buffer.from(sha256Hex(viewer.guestAccessToken)), Buffer.from(order.guestAccessTokenHash));
}

/** ORD-4: admin list, detail and manual status changes. */
export class OrderAdminService {
  constructor(
    private readonly orders: OrderRepository,
    private readonly lifecycle: OrderLifecycle,
  ) {}

  async list(query: AdminListOrdersQuery): Promise<Page<AdminOrderSummary>> {
    const { items, hasMore } = await this.orders.listAdmin(query);
    return { items, page: query.page, limit: query.limit, hasMore };
  }

  async get(orderNumber: string): Promise<AdminOrderDetail> {
    const order = await this.orders.findByNumber(orderNumber);
    if (!order) throw new NotFoundError("Order");
    return toAdminOrderDetail(order);
  }

  async updateStatus(
    orderNumber: string,
    status: "FULFILLED" | "DELIVERED" | "CANCELLED",
    adminId: string,
    note?: string,
  ): Promise<AdminOrderDetail> {
    const order = await this.orders.findByNumber(orderNumber);
    if (!order) throw new NotFoundError("Order");
    if (status === "CANCELLED") await this.lifecycle.cancel(order.id, { actor: "ADMIN", actorUserId: adminId, note: note ?? null });
    else await this.lifecycle.advance(order.id, status, adminId, note);
    return this.get(orderNumber);
  }
}
