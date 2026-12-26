import type { Db, TransactionRunner } from "../../common/db/prisma.js";
import { NotFoundError } from "../../common/errors/index.js";
import type { Logger } from "../../common/logger.js";
import type { Clock } from "../../common/time/clock.js";
import type { StockLine } from "../inventory/index.js";
import type { OrderStatus, StatusActor } from "./order-state.js";
import { InvalidStateTransitionError, OrderNeedsReviewError } from "./orders.errors.js";
import type { OrderRepository, TransitionRequest } from "./orders.repository.js";

/** The inventory operations an order's life needs (Module 3). */
export type OrderStock = {
  release(lines: StockLine[], tx: Db): Promise<void>;
  commitSale(lines: StockLine[], orderId: string, tx: Db): Promise<void>;
  restock(lines: StockLine[], orderId: string, actorUserId: string | null, tx: Db): Promise<void>;
};

export type OrderLifecycleDeps = {
  orders: OrderRepository;
  stock: OrderStock;
  transaction: TransactionRunner;
  clock: Clock;
  logger: Logger;
};

type Actor = { actor: StatusActor; actorUserId?: string | null; note?: string | null };

/**
 * Every status change of an order, each with its stock side effect in the
 * SAME transaction (ORD-2, INV-4):
 *
 * | Method          | Move                              | Stock            |
 * |-----------------|-----------------------------------|------------------|
 * | cancel          | PENDING_PAYMENT → CANCELLED       | release          |
 * | expire          | PENDING_PAYMENT → EXPIRED (job)   | release          |
 * | startCapture    | PENDING_PAYMENT → CAPTURING       | (kept reserved)  |
 * | revertCapture   | CAPTURING → PENDING_PAYMENT       | (kept reserved)  |
 * | markPaid        | CAPTURING → PAID                  | commitSale       |
 * | advance         | PAID → FULFILLED → DELIVERED      | —                |
 * | markRefunded    | PAID|FULFILLED → REFUNDED         | restock          |
 *
 * The payment methods (startCapture … markRefunded) are the port Module 6 uses.
 */
export class OrderLifecycle {
  constructor(private readonly deps: OrderLifecycleDeps) {}

  /** Buyer or admin cancels an unpaid order; its stock is released. */
  async cancel(orderId: string, who: Actor): Promise<void> {
    await this.deps.transaction(async (tx) => {
      await this.move({ orderId, from: ["PENDING_PAYMENT"], to: "CANCELLED", ...who }, tx);
      await this.deps.stock.release(await this.deps.orders.findStockLines(orderId, tx), tx);
    });
    this.deps.logger.info({ event: "order.cancelled", orderId, actor: who.actor }, "order cancelled");
  }

  /**
   * ORD-6: expires an unpaid order whose reservation has ended and releases
   * its stock. Returns false (and changes nothing) if the order was paid,
   * cancelled, is being captured, or its reservation has not ended: safe to
   * call from several workers at once.
   */
  async expire(orderId: string): Promise<boolean> {
    const now = this.deps.clock.now();
    return this.deps.transaction(async (tx) => {
      const result = await this.deps.orders.transition(
        { orderId, from: ["PENDING_PAYMENT"], to: "EXPIRED", actor: "SYSTEM", now, reservation: { expiredAt: now } },
        tx,
      );
      if (!result.moved) return false;
      await this.deps.stock.release(await this.deps.orders.findStockLines(orderId, tx), tx);
      return true;
    });
  }

  /** ORD-4: an admin ships (FULFILLED) or confirms delivery (DELIVERED). */
  async advance(orderId: string, to: "FULFILLED" | "DELIVERED", adminId: string, note?: string): Promise<void> {
    await this.deps.transaction(async (tx) => {
      if (to === "FULFILLED") {
        const order = await this.deps.orders.findById(orderId, tx);
        if (order?.needsReview) throw new OrderNeedsReviewError(order.reviewReason);
      }
      const from: OrderStatus[] = to === "FULFILLED" ? ["PAID"] : ["FULFILLED"];
      await this.move({ orderId, from, to, actor: "ADMIN", actorUserId: adminId, note: note ?? null }, tx);
    });
  }

  // --- payment port (Module 6) -------------------------------------------------

  /**
   * PENDING_PAYMENT → CAPTURING, only while the reservation is still valid
   * (architecture §6.2). After this the expiry job leaves the order alone,
   * so no stock is released while PayPal is taking the money.
   * Returns false if the order is not payable (expired, cancelled, already paid…).
   */
  async startCapture(orderId: string, who: Actor): Promise<boolean> {
    const now = this.deps.clock.now();
    return this.deps.transaction(async (tx) => {
      const result = await this.deps.orders.transition(
        { orderId, from: ["PENDING_PAYMENT"], to: "CAPTURING", now, reservation: { validAt: now }, ...who },
        tx,
      );
      return result.moved;
    });
  }

  /** Capture declined: back to PENDING_PAYMENT so the buyer can try another funding source. */
  async revertCapture(orderId: string, note: string, tx: Db): Promise<void> {
    await this.move({ orderId, from: ["CAPTURING"], to: "PENDING_PAYMENT", actor: "PAYMENT_PROVIDER", note }, tx);
  }

  /**
   * PAY-4: money captured (server-to-server result). Reserved stock leaves
   * the warehouse. Only from CAPTURING: a capture learned about some other
   * way (webhook, reconciliation) first goes through startCapture, so the
   * expiry job can never release stock that has just been paid for.
   */
  async markPaid(orderId: string, note: string, tx: Db): Promise<void> {
    await this.move({ orderId, from: ["CAPTURING"], to: "PAID", actor: "PAYMENT_PROVIDER", note }, tx);
    await this.deps.stock.commitSale(await this.deps.orders.findStockLines(orderId, tx), orderId, tx);
  }

  /** PAY-7: full refund; the goods go back on hand. */
  async markRefunded(orderId: string, adminId: string | null, note: string, tx: Db): Promise<void> {
    await this.move(
      { orderId, from: ["PAID", "FULFILLED"], to: "REFUNDED", actor: adminId ? "ADMIN" : "PAYMENT_PROVIDER", actorUserId: adminId, note },
      tx,
    );
    await this.deps.stock.restock(await this.deps.orders.findStockLines(orderId, tx), orderId, adminId, tx);
  }

  /** PAY-5: something needs a human (e.g. captured amount ≠ order total). Blocks fulfilment. */
  async flagForReview(orderId: string, reason: string, tx: Db): Promise<void> {
    await this.deps.orders.flagForReview(orderId, reason, tx);
    this.deps.logger.warn({ event: "order.needs_review", orderId, reason }, "order flagged for review");
  }

  private async move(req: Omit<TransitionRequest, "now">, tx: Db): Promise<void> {
    const result = await this.deps.orders.transition({ ...req, now: this.deps.clock.now() }, tx);
    if (result.moved) return;
    if (result.current === null) throw new NotFoundError("Order");
    throw new InvalidStateTransitionError(result.current, req.to);
  }
}
