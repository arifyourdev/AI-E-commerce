import { Link, useSearchParams } from "react-router";
import { EmptyState, ErrorState, Icon, PageHeader, Spinner } from "../components/ui";
import { formatDateTime, formatMoney, formatNumber, statusLabel } from "../lib/format";
import { useApi } from "../lib/hooks";
import { ORDER_STATUSES, type DashboardKpis, type TopProducts } from "../lib/types";

const WINDOWS = ["7", "30", "90"] as const;
type Window = (typeof WINDOWS)[number];

export function DashboardPage() {
  const [params, setParams] = useSearchParams();
  const days: Window = (WINDOWS as readonly string[]).includes(params.get("days") ?? "") ? (params.get("days") as Window) : "30";
  const kpis = useApi<{ kpis: DashboardKpis }>("/admin/dashboard/kpis");
  const top = useApi<TopProducts>(`/admin/dashboard/top-products?days=${days}&limit=8`);
  const k = kpis.data?.kpis;

  return (
    <>
      <PageHeader
        eyebrow="Overview"
        title="Dashboard"
        description={
          k ? (
            <>
              Figures in {k.timezone}, updated {formatDateTime(k.generatedAt)} (refreshed at most every minute).
            </>
          ) : (
            "Sales, orders and stock at a glance."
          )
        }
        actions={
          <button type="button" className="btn" onClick={() => (kpis.reload(), top.reload())} disabled={kpis.status === "loading"}>
            Refresh
          </button>
        }
      />

      {kpis.status === "error" && <ErrorState error={kpis.error} onRetry={kpis.reload} />}

      <section className="kpi-grid" aria-label="Revenue">
        <Kpi label="Revenue today" value={k && formatMoney(k.revenue.today.revenueCents)} sub={k && `${formatNumber(k.revenue.today.orderCount)} paid orders`} />
        <Kpi label="Last 7 days" value={k && formatMoney(k.revenue.last7Days.revenueCents)} sub={k && `${formatNumber(k.revenue.last7Days.orderCount)} paid orders`} />
        <Kpi label="Last 30 days" value={k && formatMoney(k.revenue.last30Days.revenueCents)} sub={k && `${formatNumber(k.revenue.last30Days.orderCount)} paid orders`} />
        <Kpi
          label="Average order (30 days)"
          value={k && (k.averageOrderValueCents === null ? "—" : formatMoney(k.averageOrderValueCents))}
          sub={k && (k.averageOrderValueCents === null ? "No paid orders yet" : "Including shipping and tax")}
        />
      </section>

      {k && (k.needsReviewCount > 0 || k.lowStockCount > 0) && (
        <section className="attention" aria-label="Needs attention">
          {k.needsReviewCount > 0 && (
            <Link className="attention-card attention-critical" to="/orders?needsReview=true">
              <Icon name="alert" />
              <span>
                <strong>{formatNumber(k.needsReviewCount)}</strong> {k.needsReviewCount === 1 ? "order needs" : "orders need"} review
              </span>
              <span className="attention-cta">Review →</span>
            </Link>
          )}
          {k.lowStockCount > 0 && (
            <Link className="attention-card attention-warning" to="/inventory">
              <Icon name="inventory" />
              <span>
                <strong>{formatNumber(k.lowStockCount)}</strong> {k.lowStockCount === 1 ? "variant is" : "variants are"} low on stock
              </span>
              <span className="attention-cta">Restock →</span>
            </Link>
          )}
        </section>
      )}

      <div className="dash-grid">
        <section className="card">
          <header className="card-header">
            <h2>Orders by status</h2>
            <Link to="/orders" className="link">
              All orders
            </Link>
          </header>
          {k ? <StatusBars counts={k.ordersByStatus} /> : <div className="card-loading">{kpis.status === "loading" && <Spinner />}</div>}
        </section>

        <section className="card">
          <header className="card-header">
            <h2>Top products</h2>
            <div className="segmented" role="group" aria-label="Period">
              {WINDOWS.map((w) => (
                <button
                  key={w}
                  type="button"
                  aria-pressed={days === w}
                  className={days === w ? "active" : ""}
                  onClick={() => setParams(w === "30" ? {} : { days: w }, { replace: true })}
                >
                  {w} days
                </button>
              ))}
            </div>
          </header>
          {top.status === "error" && <ErrorState error={top.error} onRetry={top.reload} />}
          {top.data && <TopProductsTable data={top.data} />}
          {!top.data && top.status === "loading" && (
            <div className="card-loading">
              <Spinner />
            </div>
          )}
        </section>
      </div>
    </>
  );
}

function Kpi({ label, value, sub }: { label: string; value: string | undefined; sub: string | undefined }) {
  return (
    <div className="kpi">
      <p className="kpi-label">{label}</p>
      <p className="kpi-value">{value ?? <span className="skeleton skeleton-lg" />}</p>
      <p className="kpi-sub">{sub ?? <span className="skeleton" />}</p>
    </div>
  );
}

/**
 * One series (order count by status) → a single accent hue, bars anchored at
 * zero, each bar labelled with its value, and the status name as text: the
 * colour never carries meaning on its own. The list is also the table view.
 */
function StatusBars({ counts }: { counts: DashboardKpis["ordersByStatus"] }) {
  const max = Math.max(1, ...ORDER_STATUSES.map((s) => counts[s] ?? 0));
  const total = ORDER_STATUSES.reduce((sum, s) => sum + (counts[s] ?? 0), 0);
  if (total === 0) return <EmptyState title="No orders yet" />;
  return (
    <ul className="bars">
      {ORDER_STATUSES.map((status) => {
        const n = counts[status] ?? 0;
        return (
          <li key={status}>
            <Link to={`/orders?status=${status}`} className="bar-row" title={`${statusLabel(status)}: ${formatNumber(n)} orders`}>
              <span className="bar-label">{statusLabel(status)}</span>
              <span className="bar-track" aria-hidden="true">
                <span className="bar-fill" style={{ width: n === 0 ? 0 : `max(4px, ${(n / max) * 100}%)` }} />
              </span>
              <span className="bar-value">{formatNumber(n)}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function TopProductsTable({ data }: { data: TopProducts }) {
  if (data.items.length === 0) return <EmptyState title={`No sales in the last ${data.days} days`} />;
  const max = Math.max(1, ...data.items.map((p) => p.revenueCents));
  return (
    <table className="table table-compact">
      <thead>
        <tr>
          <th scope="col">Product</th>
          <th scope="col" className="num">
            Units
          </th>
          <th scope="col" className="num">
            Revenue
          </th>
        </tr>
      </thead>
      <tbody>
        {data.items.map((p) => (
          <tr key={p.productId}>
            <td>
              <Link to={`/products/${p.productId}`} className="link">
                {p.productName}
              </Link>
              <span className="inline-bar" aria-hidden="true">
                <span style={{ width: `${(p.revenueCents / max) * 100}%` }} />
              </span>
            </td>
            <td className="num">{formatNumber(p.unitsSold)}</td>
            <td className="num">{formatMoney(p.revenueCents)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
