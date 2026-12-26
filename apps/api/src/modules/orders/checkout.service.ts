import type { Db, TransactionRunner } from "../../common/db/prisma.js";
import { UnauthorizedError, ValidationError } from "../../common/errors/index.js";
import { requestHash, type IdempotencyId, type IdempotencyStore } from "../../common/idempotency/idempotency.js";
import type { Logger } from "../../common/logger.js";
import { generateOpaqueToken, sha256Hex } from "../../common/security/tokens.js";
import type { Clock } from "../../common/time/clock.js";
import { guestCartHash, type CartLine, type CartOwner, type VariantDetails } from "../cart/index.js";
import type { StockLine } from "../inventory/index.js";
import type { UserRepository } from "../users/index.js";
import { generateOrderNumber } from "./order-state.js";
import { CartEmptyError, PriceChangedError } from "./orders.errors.js";
import { toOrderDetail } from "./orders.mappers.js";
import type { OrderRepository } from "./orders.repository.js";
import type { CheckoutInput } from "./orders.schemas.js";
import type { OrderDetail, OrderItemView } from "./orders.types.js";
import { computeTotals, type PricingConfig } from "./pricing.js";

export const CHECKOUT_ROUTE = "POST /api/v1/checkout";

/** The cart operations checkout needs (Module 4), all inside checkout's transaction. */
export type CheckoutCart = {
  lockForCheckout(owner: CartOwner, tx: Db): Promise<{ cartId: string; lines: CartLine[] } | null>;
  describeVariants(variantIds: string[], tx: Db): Promise<Map<string, VariantDetails>>;
  clearLocked(cartId: string, tx: Db): Promise<void>;
};

export type CheckoutDeps = {
  orders: OrderRepository;
  cart: CheckoutCart;
  stock: { reserve(lines: StockLine[], tx: Db): Promise<void> };
  users: Pick<UserRepository, "findById">;
  idempotency: IdempotencyStore;
  transaction: TransactionRunner;
  clock: Clock;
  logger: Logger;
};

export type CheckoutOptions = PricingConfig & { reservationMinutes: number; currency: "USD" };

export type CheckoutResult = {
  order: OrderDetail;
  /** Guests only: the secret for the order_access cookie (only its hash is stored). */
  guestAccessToken: string | null;
  /** True when this is a retry answered from the idempotency record. */
  replayed: boolean;
};

/**
 * ORD-1 + ORD-5 + INV-3/4: turns the cart into an order in ONE transaction:
 *
 *   lock cart → reserve stock (atomic, all-or-nothing) → snapshot names and
 *   prices → compute totals → insert order, lines, history → clear cart →
 *   mark the idempotency key COMPLETED
 *
 * Any failure rolls everything back, including the reservation.
 */
export class CheckoutService {
  constructor(
    private readonly deps: CheckoutDeps,
    private readonly options: CheckoutOptions,
  ) {}

  async checkout(owner: CartOwner, idempotencyKey: string, input: CheckoutInput): Promise<CheckoutResult> {
    const who = await this.identify(owner, input);
    const id: IdempotencyId = { scope: who.scope, route: CHECKOUT_ROUTE, key: idempotencyKey };

    const begin = await this.deps.idempotency.begin(id, requestHash(input));
    if (begin.kind === "replay") return this.replay(begin.body as { order: OrderDetail }, owner);

    try {
      return await this.deps.transaction((tx) => this.placeOrder(owner, who, id, input, tx));
    } catch (err) {
      // Nothing was committed: free the key so the buyer can retry (e.g. after fixing the cart).
      await this.deps.idempotency.abandon(id).catch((e: unknown) => this.deps.logger.error({ err: e }, "idempotency abandon failed"));
      throw err;
    }
  }

  private async identify(owner: CartOwner, input: CheckoutInput) {
    if (owner.kind === "user") {
      const user = await this.deps.users.findById(owner.userId);
      if (!user) throw new UnauthorizedError();
      return { email: user.email, scope: `user:${user.id}`, userId: user.id, actor: "CUSTOMER" as const };
    }
    // A guest checkout needs a guest cart; the idempotency scope is that cart.
    const cartHash = guestCartHash(owner.guestToken);
    if (!cartHash) throw new CartEmptyError();
    if (!input.email) {
      throw new ValidationError([{ location: "body", path: "email", message: "An email address is required for guest checkout." }]);
    }
    return { email: input.email, scope: `guest:${cartHash}`, userId: null, actor: "GUEST" as const };
  }

  private async placeOrder(
    owner: CartOwner,
    who: Awaited<ReturnType<CheckoutService["identify"]>>,
    id: IdempotencyId,
    input: CheckoutInput,
    tx: Db,
  ): Promise<CheckoutResult> {
    const cart = await this.deps.cart.lockForCheckout(owner, tx);
    if (!cart || cart.lines.length === 0) throw new CartEmptyError();

    // INV-3: throws InsufficientStockError (409, every short line) → full rollback.
    await this.deps.stock.reserve(cart.lines, tx);

    const details = await this.deps.cart.describeVariants(
      cart.lines.map((l) => l.variantId),
      tx,
    );
    const items: OrderItemView[] = cart.lines.map((line) => {
      const d = details.get(line.variantId);
      if (!d) throw new Error(`checkout: variant ${line.variantId} reserved but not found`);
      return {
        variantId: d.variantId,
        productId: d.productId,
        productName: d.productName,
        variantLabel: d.options.map((o) => o.value).join(" / "),
        sku: d.sku,
        unitPriceCents: d.priceCents,
        quantity: line.quantity,
        lineTotalCents: d.priceCents * line.quantity,
      };
    });
    const totals = computeTotals(
      items.reduce((n, i) => n + i.lineTotalCents, 0),
      this.options,
    );
    if (input.expectedTotalCents !== undefined && input.expectedTotalCents !== totals.totalCents) {
      throw new PriceChangedError(input.expectedTotalCents, totals.totalCents);
    }

    const guestAccessToken = who.userId === null ? generateOpaqueToken() : null;
    const now = this.deps.clock.now();
    const orderId = await this.deps.orders.create(
      {
        ...totals,
        orderNumber: generateOrderNumber(),
        userId: who.userId,
        email: who.email,
        currency: this.options.currency,
        shippingAddress: input.shippingAddress,
        phone: input.phone,
        guestAccessTokenHash: guestAccessToken ? sha256Hex(guestAccessToken) : null,
        createdAt: now,
        reservationExpiresAt: new Date(now.getTime() + this.options.reservationMinutes * 60_000),
        items,
      },
      who.actor,
      who.userId,
      tx,
    );
    await this.deps.cart.clearLocked(cart.cartId, tx);

    const order = toOrderDetail((await this.deps.orders.findById(orderId, tx))!);
    // JSON round trip: the stored body is exactly what the client receives.
    await this.deps.idempotency.complete(id, { status: 201, body: JSON.parse(JSON.stringify({ order })) }, tx);
    this.deps.logger.info(
      { event: "order.created", orderId, orderNumber: order.orderNumber, totalCents: totals.totalCents, guest: who.userId === null },
      "order created",
    );
    return { order, guestAccessToken, replayed: false };
  }

  /**
   * Same key, same body: answer with the stored response. A guest's first
   * response may never have arrived (that is why they retry), so they get a
   * NEW access secret; the old one stops working. The scope (their cart
   * token) proves it is the same browser.
   */
  private async replay(body: { order: OrderDetail }, owner: CartOwner): Promise<CheckoutResult> {
    let guestAccessToken: string | null = null;
    if (owner.kind === "guest") {
      const record = await this.deps.orders.findByNumber(body.order.orderNumber);
      if (record) {
        guestAccessToken = generateOpaqueToken();
        await this.deps.orders.setGuestAccessHash(record.id, sha256Hex(guestAccessToken));
      }
    }
    return { order: body.order, guestAccessToken, replayed: true };
  }
}
