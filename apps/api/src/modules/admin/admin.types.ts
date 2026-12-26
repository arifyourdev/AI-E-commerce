import type { OrderStatus } from "../orders/index.js";

export type RevenueWindow = {
  /** Sum of order totals (incl. shipping and tax) of orders paid in the window and not refunded. */
  revenueCents: number;
  orderCount: number;
};

/** ADM-1. Cached for 60 s (ADM-4); `generatedAt` tells the UI how fresh it is. */
export type DashboardKpis = {
  generatedAt: string;
  timezone: string;
  revenue: { today: RevenueWindow; last7Days: RevenueWindow; last30Days: RevenueWindow };
  /** Over the last 30 days; null when there were no paid orders. */
  averageOrderValueCents: number | null;
  /** Every status, including those with 0 orders. */
  ordersByStatus: Record<OrderStatus, number>;
  needsReviewCount: number;
  lowStockCount: number;
};

/** ADM-2 */
export type TopProduct = {
  productId: string;
  productName: string;
  productSlug: string;
  unitsSold: number;
  revenueCents: number;
};

export type TopProducts = { generatedAt: string; days: number; items: TopProduct[] };
