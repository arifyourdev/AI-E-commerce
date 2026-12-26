import { Prisma, type Db, type PrismaClient } from "../../common/db/prisma.js";
import type { Movement, MovementReason, NewMovement, StockLevel, VariantStockView } from "./inventory.types.js";

/**
 * Every stock change is ONE conditional UPDATE: the check ("is there enough?")
 * and the change happen atomically under the row lock Postgres takes for the
 * UPDATE, so concurrent requests can never both see the same last unit
 * (requirements §5.1). 0 rows updated = the condition failed.
 * The CHECK constraints on product_variants are the last line of defence.
 */
export interface InventoryRepository {
  /** +qty reserved if the variant is for sale and has qty available; null otherwise. */
  reserve(variantId: string, qty: number, tx: Db): Promise<StockLevel | null>;
  /** −qty reserved; null if fewer than qty are reserved. */
  release(variantId: string, qty: number, tx: Db): Promise<StockLevel | null>;
  /** −qty on hand AND −qty reserved (the goods leave); null if fewer than qty are reserved. */
  commitSale(variantId: string, qty: number, tx: Db): Promise<StockLevel | null>;
  /** +qty on hand (refunded goods come back); null if the variant does not exist. */
  restock(variantId: string, qty: number, tx: Db): Promise<StockLevel | null>;
  /** Units that can be reserved now, per variant (0 if unknown, inactive or not for sale). */
  findAvailable(variantIds: string[], db?: Db): Promise<Map<string, number>>;

  /** Locks the variant row (product not deleted) and returns its stock; null if it does not exist. */
  lockForAdjustment(variantId: string, tx: Db): Promise<VariantStockView | null>;
  setOnHand(variantId: string, stockOnHand: number, tx: Db): Promise<void>;
  insertMovements(rows: NewMovement[], tx: Db): Promise<Movement[]>;

  findView(variantId: string, db?: Db): Promise<VariantStockView | null>;
  listMovements(variantId: string, page: number, limit: number): Promise<{ items: Movement[]; hasMore: boolean }>;
  listLowStock(page: number, limit: number): Promise<{ items: VariantStockView[]; hasMore: boolean }>;
  countLowStock(): Promise<number>;
}

type LevelRow = { id: string; stock_on_hand: number; stock_reserved: number; low_stock_threshold: number };

const toLevel = (rows: LevelRow[]): StockLevel | null => {
  const r = rows[0];
  return r
    ? { variantId: r.id, stockOnHand: r.stock_on_hand, stockReserved: r.stock_reserved, lowStockThreshold: r.low_stock_threshold }
    : null;
};

type ViewRow = {
  variant_id: string;
  product_id: string;
  product_name: string;
  sku: string;
  option_signature: string;
  stock_on_hand: number;
  stock_reserved: number;
  low_stock_threshold: number;
  is_active: boolean;
};

const toView = (r: ViewRow): VariantStockView => {
  const available = r.stock_on_hand - r.stock_reserved;
  return {
    variantId: r.variant_id,
    productId: r.product_id,
    productName: r.product_name,
    sku: r.sku,
    optionSignature: r.option_signature,
    stockOnHand: r.stock_on_hand,
    stockReserved: r.stock_reserved,
    available,
    lowStockThreshold: r.low_stock_threshold,
    lowStock: available <= r.low_stock_threshold,
    isActive: r.is_active,
  };
};

const VIEW_COLUMNS = Prisma.sql`
  v.id AS variant_id, v.product_id, p.name AS product_name, v.sku, v.option_signature,
  v.stock_on_hand, v.stock_reserved, v.low_stock_threshold, v.is_active`;

type MovementRow = {
  id: bigint;
  variantId: string;
  delta: number;
  stockAfter: number;
  reason: MovementReason;
  orderId: string | null;
  actorUserId: string | null;
  note: string | null;
  createdAt: Date;
};

const toMovement = (m: MovementRow): Movement => ({ ...m, id: m.id.toString() });

export class PrismaInventoryRepository implements InventoryRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async reserve(variantId: string, qty: number, tx: Db): Promise<StockLevel | null> {
    // Only sellable stock: active variant of an active, not deleted product.
    return toLevel(
      await tx.$queryRaw<LevelRow[]>`
        UPDATE product_variants v
           SET stock_reserved = v.stock_reserved + ${qty}
          FROM products p
         WHERE v.id = ${variantId}::uuid
           AND p.id = v.product_id
           AND v.is_active AND p.is_active AND p.deleted_at IS NULL
           AND v.stock_on_hand - v.stock_reserved >= ${qty}
        RETURNING v.id, v.stock_on_hand, v.stock_reserved, v.low_stock_threshold`,
    );
  }

  async release(variantId: string, qty: number, tx: Db): Promise<StockLevel | null> {
    // No "for sale" condition: a reservation must always be releasable.
    return toLevel(
      await tx.$queryRaw<LevelRow[]>`
        UPDATE product_variants
           SET stock_reserved = stock_reserved - ${qty}
         WHERE id = ${variantId}::uuid AND stock_reserved >= ${qty}
        RETURNING id, stock_on_hand, stock_reserved, low_stock_threshold`,
    );
  }

  async commitSale(variantId: string, qty: number, tx: Db): Promise<StockLevel | null> {
    // stock_on_hand >= stock_reserved >= qty, so on hand cannot go negative.
    return toLevel(
      await tx.$queryRaw<LevelRow[]>`
        UPDATE product_variants
           SET stock_on_hand = stock_on_hand - ${qty},
               stock_reserved = stock_reserved - ${qty},
               updated_at = now()
         WHERE id = ${variantId}::uuid AND stock_reserved >= ${qty}
        RETURNING id, stock_on_hand, stock_reserved, low_stock_threshold`,
    );
  }

  async restock(variantId: string, qty: number, tx: Db): Promise<StockLevel | null> {
    // Also for deleted products: a refund must always be able to put goods back.
    return toLevel(
      await tx.$queryRaw<LevelRow[]>`
        UPDATE product_variants
           SET stock_on_hand = stock_on_hand + ${qty}, updated_at = now()
         WHERE id = ${variantId}::uuid
        RETURNING id, stock_on_hand, stock_reserved, low_stock_threshold`,
    );
  }

  async findAvailable(variantIds: string[], db: Db = this.prisma): Promise<Map<string, number>> {
    const result = new Map<string, number>(variantIds.map((id) => [id, 0]));
    if (variantIds.length === 0) return result;
    const rows = await db.$queryRaw<Array<{ id: string; available: number }>>`
      SELECT v.id, v.stock_on_hand - v.stock_reserved AS available
        FROM product_variants v JOIN products p ON p.id = v.product_id
       WHERE v.id IN (${Prisma.join(variantIds.map((id) => Prisma.sql`${id}::uuid`))})
         AND v.is_active AND p.is_active AND p.deleted_at IS NULL`;
    for (const r of rows) result.set(r.id, r.available);
    return result;
  }

  async lockForAdjustment(variantId: string, tx: Db): Promise<VariantStockView | null> {
    const rows = await tx.$queryRaw<ViewRow[]>`
      SELECT ${VIEW_COLUMNS}
        FROM product_variants v JOIN products p ON p.id = v.product_id
       WHERE v.id = ${variantId}::uuid AND p.deleted_at IS NULL
       FOR UPDATE OF v`;
    return rows[0] ? toView(rows[0]) : null;
  }

  async setOnHand(variantId: string, stockOnHand: number, tx: Db): Promise<void> {
    await tx.$executeRaw`
      UPDATE product_variants SET stock_on_hand = ${stockOnHand}, updated_at = now() WHERE id = ${variantId}::uuid`;
  }

  async insertMovements(rows: NewMovement[], tx: Db): Promise<Movement[]> {
    // createManyAndReturn: one INSERT for all lines of an order.
    const created = await tx.inventoryMovement.createManyAndReturn({ data: rows });
    return created.map(toMovement);
  }

  async findView(variantId: string, db: Db = this.prisma): Promise<VariantStockView | null> {
    const rows = await db.$queryRaw<ViewRow[]>`
      SELECT ${VIEW_COLUMNS}
        FROM product_variants v JOIN products p ON p.id = v.product_id
       WHERE v.id = ${variantId}::uuid AND p.deleted_at IS NULL`;
    return rows[0] ? toView(rows[0]) : null;
  }

  async listMovements(variantId: string, page: number, limit: number) {
    const rows = await this.prisma.inventoryMovement.findMany({
      where: { variantId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * limit,
      take: limit + 1, // one extra row tells whether there is a next page
    });
    return { items: rows.slice(0, limit).map(toMovement), hasMore: rows.length > limit };
  }

  async listLowStock(page: number, limit: number) {
    // Compares two columns, so no index helps; a scan of the variants is cheap
    // at this catalog size (03-database-schema.md §6).
    const rows = await this.prisma.$queryRaw<ViewRow[]>`
      SELECT ${VIEW_COLUMNS}
        FROM product_variants v JOIN products p ON p.id = v.product_id
       WHERE ${LOW_STOCK_CONDITION}
       ORDER BY v.stock_on_hand - v.stock_reserved ASC, v.sku ASC
       LIMIT ${limit + 1} OFFSET ${(page - 1) * limit}`;
    return { items: rows.slice(0, limit).map(toView), hasMore: rows.length > limit };
  }

  async countLowStock(): Promise<number> {
    const rows = await this.prisma.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n
        FROM product_variants v JOIN products p ON p.id = v.product_id
       WHERE ${LOW_STOCK_CONDITION}`;
    return rows[0]?.n ?? 0;
  }
}

/** INV-5, one definition for the list and the dashboard count: sellable and available ≤ threshold. */
const LOW_STOCK_CONDITION = Prisma.sql`
  v.is_active AND p.is_active AND p.deleted_at IS NULL
  AND v.stock_on_hand - v.stock_reserved <= v.low_stock_threshold`;
