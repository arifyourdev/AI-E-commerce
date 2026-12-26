import type { Db, TransactionRunner } from "../../common/db/prisma.js";
import { NotFoundError } from "../../common/errors/index.js";
import type { Logger } from "../../common/logger.js";
import { generateOpaqueToken, sha256Hex } from "../../common/security/tokens.js";
import { InsufficientStockError } from "../inventory/index.js";
import { CartFullError, VariantUnavailableError } from "./cart.errors.js";
import type { CartRepository } from "./cart.repository.js";
import { MAX_CART_LINES, MAX_QUANTITY_PER_LINE, type AddItemInput } from "./cart.schemas.js";
import type {
  CartItemView,
  CartLine,
  CartOwner,
  CartResult,
  CartView,
  CartWarning,
  CookieInstruction,
  VariantDetails,
} from "./cart.types.js";

/** The part of the inventory module the cart needs (CART-3). */
export type StockReader = { getAvailable(variantIds: string[], db?: Db): Promise<Map<string, number>> };

export type CartDeps = {
  carts: CartRepository;
  stock: StockReader;
  transaction: TransactionRunner;
  logger: Logger;
};

/** A cookie value we issued: 32 random bytes, base64url. Anything else is ignored. */
const GUEST_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const EMPTY_CART: CartView = { items: [], itemCount: 0, subtotalCents: 0, currency: "USD", canCheckout: false };

type WriteContext = { cartId: string; tx: Db; warnings: CartWarning[] };

/**
 * Server-side carts for customers and guests (CART-1..4).
 *
 * Every write runs in one transaction that first LOCKS the cart row, so
 * concurrent writes to the same cart (two tabs, double clicks) are applied
 * one after the other and never lose an update. Stock is only READ here; it
 * is reserved at checkout (Module 5), so a cart never holds stock.
 */
export class CartService {
  constructor(private readonly deps: CartDeps) {}

  async getCart(owner: CartOwner): Promise<CartResult> {
    // A signed-in user who still has a guest cookie: merge first (CART-4).
    if (owner.kind === "user" && owner.guestToken !== undefined) return this.write(owner, async () => {});

    if (owner.kind === "user") {
      const cartId = await this.deps.carts.findIdByUser(owner.userId);
      return { cart: await this.view(cartId), warnings: [], cookie: null };
    }
    const hash = guestCartHash(owner.guestToken);
    const cartId = hash ? await this.deps.carts.findIdByGuestHash(hash) : null;
    // A cookie that matches no cart (cleaned up or already merged) is useless: remove it.
    const cookie: CookieInstruction = owner.guestToken !== undefined && !cartId ? { action: "clear" } : null;
    return { cart: await this.view(cartId), warnings: [], cookie };
  }

  /** Adds to the line (or creates it), limited to available stock and 99 (CART-3). */
  async addItem(owner: CartOwner, input: AddItemInput): Promise<CartResult> {
    const details = await this.requireSellable(input.variantId);
    return this.write(owner, async ({ cartId, tx, warnings }) => {
      const lines = await this.deps.carts.findLines(cartId, tx);
      const existing = lines.find((l) => l.variantId === input.variantId)?.quantity ?? 0;
      if (existing === 0 && lines.length >= MAX_CART_LINES) throw new CartFullError(MAX_CART_LINES);
      await this.setLimited(cartId, details.variantId, existing + input.quantity, tx, warnings);
    });
  }

  /** Sets the line's quantity, limited to available stock (CART-3). */
  async updateItem(owner: CartOwner, variantId: string, quantity: number): Promise<CartResult> {
    return this.write(owner, async ({ cartId, tx, warnings }) => {
      const lines = await this.deps.carts.findLines(cartId, tx);
      if (!lines.some((l) => l.variantId === variantId)) throw new NotFoundError("Cart item");
      await this.requireSellable(variantId, tx);
      await this.setLimited(cartId, variantId, quantity, tx, warnings);
    });
  }

  /** Idempotent: removing a line that is not there still returns the cart. */
  async removeItem(owner: CartOwner, variantId: string): Promise<CartResult> {
    return this.write(owner, async ({ cartId, tx }) => this.deps.carts.removeLine(cartId, variantId, tx), { create: false });
  }

  async clear(owner: CartOwner): Promise<CartResult> {
    return this.write(owner, async ({ cartId, tx }) => this.deps.carts.clear(cartId, tx), { create: false });
  }

  // --- for checkout (Module 5): all inside the caller's transaction ----------

  /**
   * Locks the owner's cart and returns its lines; null if the owner has no cart.
   * A signed-in user's leftover guest cookie is IGNORED here: merging during
   * checkout could add items the buyer has not seen. (GET /cart merges.)
   */
  async lockForCheckout(owner: CartOwner, tx: Db): Promise<{ cartId: string; lines: CartLine[] } | null> {
    let cartId: string | null;
    if (owner.kind === "user") {
      cartId = (await this.deps.carts.findIdByUser(owner.userId, tx))
        ? await this.deps.carts.lockOrCreateUserCart(owner.userId, tx)
        : null;
    } else {
      const hash = guestCartHash(owner.guestToken);
      cartId = hash ? await this.deps.carts.lockGuestCart(hash, tx) : null;
    }
    return cartId ? { cartId, lines: await this.deps.carts.findLines(cartId, tx) } : null;
  }

  /** Current product data for an order snapshot (ORD-1). */
  describeVariants(variantIds: string[], tx: Db): Promise<Map<string, VariantDetails>> {
    return this.deps.carts.findVariantDetails(variantIds, tx);
  }

  async clearLocked(cartId: string, tx: Db): Promise<void> {
    await this.deps.carts.clear(cartId, tx);
  }

  // --- internals -------------------------------------------------------------

  /**
   * Opens a transaction, resolves and locks the owner's cart (merging a guest
   * cart into a user's), runs `fn`, commits, then builds the view.
   * With create: false, a guest without a cart gets an empty cart and nothing is created.
   */
  private async write(
    owner: CartOwner,
    fn: (ctx: WriteContext) => Promise<void>,
    { create = true }: { create?: boolean } = {},
  ): Promise<CartResult> {
    const warnings: CartWarning[] = [];
    const { cartId, cookie } = await this.deps.transaction(async (tx) => {
      const resolved = await this.lockCart(owner, tx, warnings, create);
      if (resolved.cartId) await fn({ cartId: resolved.cartId, tx, warnings });
      return resolved;
    });
    return { cart: await this.view(cartId), warnings, cookie };
  }

  private async lockCart(
    owner: CartOwner,
    tx: Db,
    warnings: CartWarning[],
    create: boolean,
  ): Promise<{ cartId: string | null; cookie: CookieInstruction }> {
    if (owner.kind === "user") {
      // Lock order is always user cart → guest cart, so concurrent merges cannot deadlock.
      const cartId = await this.deps.carts.lockOrCreateUserCart(owner.userId, tx);
      if (owner.guestToken === undefined) return { cartId, cookie: null };
      const hash = guestCartHash(owner.guestToken);
      const guestCartId = hash ? await this.deps.carts.lockGuestCart(hash, tx) : null;
      if (guestCartId) await this.merge(cartId, guestCartId, tx, warnings);
      return { cartId, cookie: { action: "clear" } };
    }

    const hash = guestCartHash(owner.guestToken);
    const existing = hash ? await this.deps.carts.lockGuestCart(hash, tx) : null;
    if (existing) {
      // Re-send the cookie on every write: a sliding 30-day lifetime, like the cleanup job's.
      return { cartId: existing, cookie: { action: "set", token: owner.guestToken! } };
    }
    if (!create) return { cartId: null, cookie: owner.guestToken !== undefined ? { action: "clear" } : null };
    const token = generateOpaqueToken();
    return { cartId: await this.deps.carts.createGuestCart(sha256Hex(token), tx), cookie: { action: "set", token } };
  }

  /** CART-4: guest lines are added to the user's cart, limited to stock, then the guest cart is deleted. */
  private async merge(userCartId: string, guestCartId: string, tx: Db, warnings: CartWarning[]): Promise<void> {
    // Sequential on purpose: a transaction runs on one connection.
    const userLines = await this.deps.carts.findLines(userCartId, tx);
    const guestLines = await this.deps.carts.findLines(guestCartId, tx);
    const ids = guestLines.map((l) => l.variantId);
    const details = await this.deps.carts.findVariantDetails(ids, tx);
    const available = await this.deps.stock.getAvailable(ids, tx);
    const plan = planMerge(userLines, guestLines, details, available);
    for (const line of plan.set) await this.deps.carts.setLine(userCartId, line.variantId, line.quantity, tx);
    warnings.push(...plan.warnings);
    await this.deps.carts.deleteCart(guestCartId, tx);
    this.deps.logger.info({ event: "cart.merged", lines: guestLines.length, warnings: plan.warnings.length }, "guest cart merged");
  }

  private async setLimited(cartId: string, variantId: string, requested: number, tx: Db, warnings: CartWarning[]) {
    const available = (await this.deps.stock.getAvailable([variantId], tx)).get(variantId) ?? 0;
    const quantity = Math.min(requested, available, MAX_QUANTITY_PER_LINE);
    if (quantity < 1) throw new InsufficientStockError([{ variantId, requested, available: Math.max(0, available) }]);
    await this.deps.carts.setLine(cartId, variantId, quantity, tx);
    if (quantity < requested) warnings.push(quantityLimited(variantId, requested, quantity));
  }

  private async requireSellable(variantId: string, db?: Db): Promise<VariantDetails> {
    const details = (await this.deps.carts.findVariantDetails([variantId], db)).get(variantId);
    if (!details) throw new NotFoundError("Variant");
    if (!details.sellable) throw new VariantUnavailableError(variantId);
    return details;
  }

  /** CART-2: product data, prices and stock are re-read on every view. */
  private async view(cartId: string | null): Promise<CartView> {
    if (!cartId) return EMPTY_CART;
    const lines = await this.deps.carts.findLines(cartId);
    const ids = lines.map((l) => l.variantId);
    const [details, available] = await Promise.all([
      this.deps.carts.findVariantDetails(ids),
      this.deps.stock.getAvailable(ids),
    ]);
    return buildCartView(lines, details, available);
  }
}

/** SHA-256 of a well-formed guest cart token; null for a missing or malformed one. */
export function guestCartHash(token: string | undefined): string | null {
  return token !== undefined && GUEST_TOKEN_PATTERN.test(token) ? sha256Hex(token) : null;
}

function quantityLimited(variantId: string, requested: number, quantity: number): CartWarning {
  return {
    code: "QUANTITY_LIMITED",
    variantId,
    requested,
    quantity,
    message: `Only ${quantity} can be added for this item; the quantity was reduced.`,
  };
}

/** Pure: lines + fresh product data + fresh stock → what the shopper sees. */
export function buildCartView(lines: CartLine[], details: Map<string, VariantDetails>, available: Map<string, number>): CartView {
  const items: CartItemView[] = [];
  for (const line of lines) {
    const d = details.get(line.variantId);
    if (!d) continue; // variant row gone (variants are never hard-deleted; defensive)
    const stock = available.get(line.variantId) ?? 0;
    const status = !d.sellable ? "UNAVAILABLE" : stock < line.quantity ? "INSUFFICIENT_STOCK" : "OK";
    items.push({
      variantId: d.variantId,
      productId: d.productId,
      productSlug: d.productSlug,
      productName: d.productName,
      sku: d.sku,
      options: d.options,
      image: d.image,
      unitPriceCents: d.priceCents,
      compareAtPriceCents: d.compareAtPriceCents,
      quantity: line.quantity,
      lineTotalCents: d.priceCents * line.quantity,
      status,
      ...(status === "INSUFFICIENT_STOCK" ? { availableQuantity: Math.max(0, Math.min(stock, MAX_QUANTITY_PER_LINE)) } : {}),
    });
  }
  return {
    items,
    itemCount: items.reduce((n, i) => n + i.quantity, 0),
    subtotalCents: items.filter((i) => i.status !== "UNAVAILABLE").reduce((n, i) => n + i.lineTotalCents, 0),
    currency: "USD",
    canCheckout: items.length > 0 && items.every((i) => i.status === "OK"),
  };
}

/**
 * Pure merge rules (CART-4):
 * - quantities are summed, limited to available stock and 99;
 * - a line the user ALREADY had is never reduced by the merge (the view
 *   flags it if stock has since dropped);
 * - guest lines that are not for sale, sold out, or beyond the 50-line limit
 *   are dropped, each with a warning.
 */
export function planMerge(
  userLines: CartLine[],
  guestLines: CartLine[],
  details: Map<string, VariantDetails>,
  available: Map<string, number>,
): { set: CartLine[]; warnings: CartWarning[] } {
  const userQty = new Map(userLines.map((l) => [l.variantId, l.quantity]));
  let lineCount = userLines.length;
  const set: CartLine[] = [];
  const warnings: CartWarning[] = [];
  const removed = (variantId: string, reason: "UNAVAILABLE" | "OUT_OF_STOCK" | "CART_FULL", message: string) =>
    warnings.push({ code: "ITEM_REMOVED", variantId, reason, message });

  for (const g of guestLines) {
    const mine = userQty.get(g.variantId) ?? 0;
    const d = details.get(g.variantId);
    if (!d || !d.sellable) {
      if (mine === 0) removed(g.variantId, "UNAVAILABLE", "An item from your guest cart is no longer for sale.");
      continue;
    }
    if (mine === 0 && lineCount >= MAX_CART_LINES) {
      removed(g.variantId, "CART_FULL", `Your cart is full (${MAX_CART_LINES} items); an item was not added.`);
      continue;
    }
    const wanted = mine + g.quantity;
    const limit = Math.min(available.get(g.variantId) ?? 0, MAX_QUANTITY_PER_LINE);
    const quantity = Math.max(mine, Math.min(wanted, limit));
    if (quantity === 0) {
      removed(g.variantId, "OUT_OF_STOCK", "An item from your guest cart is sold out.");
      continue;
    }
    if (mine === 0) lineCount += 1;
    if (quantity !== mine) set.push({ variantId: g.variantId, quantity });
    if (quantity < wanted) warnings.push(quantityLimited(g.variantId, wanted, quantity));
  }
  return { set, warnings };
}
