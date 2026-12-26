import type { Db, PrismaClient } from "../../common/db/prisma.js";
import type { CartLine, VariantDetails } from "./cart.types.js";

export interface CartRepository {
  findIdByUser(userId: string, db?: Db): Promise<string | null>;
  findIdByGuestHash(hash: string, db?: Db): Promise<string | null>;
  /**
   * Gets or creates the user's cart and LOCKS its row for the transaction.
   * Atomic (INSERT … ON CONFLICT), so two first requests cannot create two carts.
   */
  lockOrCreateUserCart(userId: string, tx: Db): Promise<string>;
  /** Locks and touches the guest cart; null if the token matches no cart. */
  lockGuestCart(hash: string, tx: Db): Promise<string | null>;
  createGuestCart(hash: string, tx: Db): Promise<string>;
  deleteCart(cartId: string, tx: Db): Promise<void>;

  /** Lines in the order they were first added. */
  findLines(cartId: string, db?: Db): Promise<CartLine[]>;
  setLine(cartId: string, variantId: string, quantity: number, tx: Db): Promise<void>;
  removeLine(cartId: string, variantId: string, tx: Db): Promise<void>;
  clear(cartId: string, tx: Db): Promise<void>;

  findVariantDetails(variantIds: string[], db?: Db): Promise<Map<string, VariantDetails>>;
  /** CART-5: deletes up to `limit` guest carts untouched since `cutoff`; returns how many. */
  deleteAbandonedGuestCarts(cutoff: Date, limit: number): Promise<number>;
}

export class PrismaCartRepository implements CartRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findIdByUser(userId: string, db: Db = this.prisma) {
    return (await db.cart.findUnique({ where: { userId }, select: { id: true } }))?.id ?? null;
  }

  async findIdByGuestHash(hash: string, db: Db = this.prisma) {
    return (await db.cart.findUnique({ where: { guestTokenHash: hash }, select: { id: true } }))?.id ?? null;
  }

  async lockOrCreateUserCart(userId: string, tx: Db): Promise<string> {
    // Meets Prisma's conditions for a native database upsert (one unique
    // field in `where`, same value in `create`, no nested writes), so this is
    // a single INSERT … ON CONFLICT DO UPDATE, which also row-locks the cart.
    const cart = await tx.cart.upsert({
      where: { userId },
      create: { userId },
      update: { updatedAt: new Date() },
      select: { id: true },
    });
    return cart.id;
  }

  async lockGuestCart(hash: string, tx: Db): Promise<string | null> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      UPDATE carts SET updated_at = now() WHERE guest_token_hash = ${hash} RETURNING id`;
    return rows[0]?.id ?? null;
  }

  async createGuestCart(hash: string, tx: Db): Promise<string> {
    return (await tx.cart.create({ data: { guestTokenHash: hash }, select: { id: true } })).id;
  }

  async deleteCart(cartId: string, tx: Db): Promise<void> {
    await tx.cart.delete({ where: { id: cartId } }); // items cascade
  }

  async findLines(cartId: string, db: Db = this.prisma): Promise<CartLine[]> {
    return db.cartItem.findMany({
      where: { cartId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { variantId: true, quantity: true },
    });
  }

  async setLine(cartId: string, variantId: string, quantity: number, tx: Db): Promise<void> {
    // The cart row is locked by the caller, so no concurrent write can interleave.
    await tx.cartItem.upsert({
      where: { cartId_variantId: { cartId, variantId } },
      create: { cartId, variantId, quantity },
      update: { quantity },
    });
  }

  async removeLine(cartId: string, variantId: string, tx: Db): Promise<void> {
    await tx.cartItem.deleteMany({ where: { cartId, variantId } });
  }

  async clear(cartId: string, tx: Db): Promise<void> {
    await tx.cartItem.deleteMany({ where: { cartId } });
  }

  async findVariantDetails(variantIds: string[], db: Db = this.prisma): Promise<Map<string, VariantDetails>> {
    if (variantIds.length === 0) return new Map();
    const rows = await db.productVariant.findMany({
      where: { id: { in: variantIds } },
      select: {
        id: true,
        sku: true,
        priceCents: true,
        compareAtPriceCents: true,
        isActive: true,
        product: {
          select: {
            id: true,
            slug: true,
            name: true,
            isActive: true,
            deletedAt: true,
            images: { orderBy: { position: "asc" }, take: 1, select: { url: true, alt: true } },
          },
        },
        optionValues: {
          select: { optionValue: { select: { value: true, option: { select: { name: true, position: true } } } } },
        },
      },
    });
    return new Map(
      rows.map((v) => [
        v.id,
        {
          variantId: v.id,
          productId: v.product.id,
          productSlug: v.product.slug,
          productName: v.product.name,
          sku: v.sku,
          options: v.optionValues
            .map((o) => o.optionValue)
            .sort((a, b) => a.option.position - b.option.position)
            .map((o) => ({ name: o.option.name, value: o.value })),
          image: v.product.images[0] ?? null,
          priceCents: v.priceCents,
          compareAtPriceCents: v.compareAtPriceCents,
          sellable: v.isActive && v.product.isActive && v.product.deletedAt === null,
        },
      ]),
    );
  }

  async deleteAbandonedGuestCarts(cutoff: Date, limit: number): Promise<number> {
    // SKIP LOCKED: safe with several workers, and never waits on a cart a
    // shopper is writing to right now.
    return this.prisma.$executeRaw`
      DELETE FROM carts WHERE id IN (
        SELECT id FROM carts
         WHERE user_id IS NULL AND updated_at < ${cutoff}
         ORDER BY updated_at
         LIMIT ${limit}
         FOR UPDATE SKIP LOCKED)`;
  }
}
