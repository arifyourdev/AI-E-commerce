import type { CachePort } from "../../common/cache/cache.js";
import type { Clock } from "../../common/time/clock.js";
import { ORDER_STATUSES, type OrderStatus } from "../orders/index.js";
import type { DashboardKpis, TopProducts } from "./admin.types.js";
import type { DashboardRepository } from "./dashboard.repository.js";

/** ADM-4: dashboard numbers may be up to this old. */
export const KPI_CACHE_TTL_SECONDS = 60;

export type DashboardDeps = {
  dashboard: DashboardRepository;
  /** From the inventory module, so the low-stock rule lives in one place. */
  lowStock: { countLowStock(): Promise<number> };
  cache: CachePort;
  clock: Clock;
  timezone: string;
};

/**
 * Admin dashboard figures (ADM-1, ADM-2), cache-aside in Redis for 60 s
 * (ADM-4). If Redis is down the cache fails open and the queries run every time.
 * No invalidation on writes: a dashboard that is up to a minute old is the
 * documented trade-off, and it keeps every checkout and payment free of
 * cache work.
 */
export class DashboardService {
  constructor(private readonly deps: DashboardDeps) {}

  kpis(): Promise<DashboardKpis> {
    return this.deps.cache.getOrSet("admin:kpis:v1", KPI_CACHE_TTL_SECONDS, () => this.computeKpis());
  }

  topProducts(days: number, limit: number): Promise<TopProducts> {
    return this.deps.cache.getOrSet(`admin:top-products:v1:${days}:${limit}`, KPI_CACHE_TTL_SECONDS, async () => {
      const now = this.deps.clock.now();
      const since = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
      return { generatedAt: now.toISOString(), days, items: await this.deps.dashboard.topProducts(since, now, limit) };
    });
  }

  private async computeKpis(): Promise<DashboardKpis> {
    const now = this.deps.clock.now();
    const [revenue, byStatus, needsReviewCount, lowStockCount] = await Promise.all([
      this.deps.dashboard.revenue(now, this.deps.timezone),
      this.deps.dashboard.countByStatus(),
      this.deps.dashboard.countNeedsReview(),
      this.deps.lowStock.countLowStock(),
    ]);
    const ordersByStatus = Object.fromEntries(ORDER_STATUSES.map((s) => [s, 0])) as Record<OrderStatus, number>;
    for (const row of byStatus) ordersByStatus[row.status] = row.count;
    const d30 = revenue.last30Days;
    return {
      generatedAt: now.toISOString(),
      timezone: this.deps.timezone,
      revenue,
      averageOrderValueCents: d30.orderCount === 0 ? null : Math.round(d30.revenueCents / d30.orderCount),
      ordersByStatus,
      needsReviewCount,
      lowStockCount,
    };
  }
}
