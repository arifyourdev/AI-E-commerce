import type { PrismaClient } from "../../common/db/prisma.js";
import type { OrderStatus } from "../orders/index.js";
import type { RevenueWindow, TopProduct } from "./admin.types.js";

/**
 * Read-only reporting queries over orders (ADM-1, ADM-2).
 * "Sold" means the order is PAID, FULFILLED or DELIVERED: refunded,
 * cancelled, expired and unpaid orders never count as revenue.
 */
export interface DashboardRepository {
  revenue(now: Date, timezone: string): Promise<{ today: RevenueWindow; last7Days: RevenueWindow; last30Days: RevenueWindow }>;
  countByStatus(): Promise<Array<{ status: OrderStatus; count: number }>>;
  countNeedsReview(): Promise<number>;
  topProducts(since: Date, now: Date, limit: number): Promise<TopProduct[]>;
}

type RevenueRow = {
  today_count: number;
  today_cents: bigint;
  d7_count: number;
  d7_cents: bigint;
  d30_count: number;
  d30_cents: bigint;
};

export class PrismaDashboardRepository implements DashboardRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async revenue(now: Date, timezone: string) {
    // "Today" starts at local midnight in the store's time zone:
    // date_trunc on the local wall-clock time, then back to a timestamptz.
    // The 7- and 30-day windows are rolling (now minus N days).
    // Sums are bigint (no overflow). No index covers paid_at yet: at v1 volumes
    // this scan is cheap and cached for 60 s; add an index on (paid_at) if it grows.
    const [r] = await this.prisma.$queryRaw<RevenueRow[]>`
      WITH b AS (
        SELECT (date_trunc('day', ${now}::timestamptz AT TIME ZONE ${timezone}) AT TIME ZONE ${timezone}) AS today_start,
               ${now}::timestamptz - interval '7 days'  AS d7_start,
               ${now}::timestamptz - interval '30 days' AS d30_start
      )
      SELECT count(*) FILTER (WHERE o.paid_at >= b.today_start)::int                   AS today_count,
             coalesce(sum(o.total_cents) FILTER (WHERE o.paid_at >= b.today_start), 0)::bigint AS today_cents,
             count(*) FILTER (WHERE o.paid_at >= b.d7_start)::int                      AS d7_count,
             coalesce(sum(o.total_cents) FILTER (WHERE o.paid_at >= b.d7_start), 0)::bigint    AS d7_cents,
             count(*)::int                                                             AS d30_count,
             coalesce(sum(o.total_cents), 0)::bigint                                   AS d30_cents
        FROM orders o CROSS JOIN b
       WHERE o.status IN ('PAID', 'FULFILLED', 'DELIVERED')
         AND o.paid_at >= LEAST(b.d30_start, b.today_start)
         AND o.paid_at <= ${now}::timestamptz`;
    const w = (count: number, cents: bigint): RevenueWindow => ({ orderCount: count, revenueCents: Number(cents) });
    return {
      today: w(r!.today_count, r!.today_cents),
      last7Days: w(r!.d7_count, r!.d7_cents),
      last30Days: w(r!.d30_count, r!.d30_cents),
    };
  }

  async countByStatus() {
    const rows = await this.prisma.order.groupBy({ by: ["status"], _count: { _all: true } });
    return rows.map((r) => ({ status: r.status, count: r._count._all }));
  }

  countNeedsReview(): Promise<number> {
    return this.prisma.order.count({ where: { needsReview: true } });
  }

  async topProducts(since: Date, now: Date, limit: number): Promise<TopProduct[]> {
    // Current product name and slug (products are never hard-deleted);
    // revenue here is the sum of line totals (before shipping and tax).
    const rows = await this.prisma.$queryRaw<
      Array<{ product_id: string; name: string; slug: string; units: number; cents: bigint }>
    >`
      SELECT oi.product_id, p.name, p.slug,
             sum(oi.quantity)::int AS units,
             sum(oi.line_total_cents)::bigint AS cents
        FROM order_items oi
        JOIN orders o   ON o.id = oi.order_id
        JOIN products p ON p.id = oi.product_id
       WHERE o.status IN ('PAID', 'FULFILLED', 'DELIVERED')
         AND o.paid_at >= ${since} AND o.paid_at <= ${now}
       GROUP BY oi.product_id, p.name, p.slug
       ORDER BY units DESC, cents DESC, oi.product_id
       LIMIT ${limit}`;
    return rows.map((r) => ({
      productId: r.product_id,
      productName: r.name,
      productSlug: r.slug,
      unitsSold: r.units,
      revenueCents: Number(r.cents),
    }));
  }
}
