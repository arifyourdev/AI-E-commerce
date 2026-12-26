import type { FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { EmptyState, ErrorState, PageHeader, Pagination, Pill, SkeletonRows, StatusPill, usePageParam } from "../components/ui";
import { queryString } from "../lib/api";
import { formatDateTime, formatMoney, formatNumber, statusLabel } from "../lib/format";
import { useApi } from "../lib/hooks";
import { ORDER_STATUSES, type AdminOrderSummary, type OrderStatus, type Page } from "../lib/types";

const LIMIT = 25;

export function OrdersPage() {
  const [params, setParams] = useSearchParams();
  const page = usePageParam();
  const status = (ORDER_STATUSES as readonly string[]).includes(params.get("status") ?? "") ? (params.get("status") as OrderStatus) : undefined;
  const needsReview = params.get("needsReview") === "true" ? true : undefined;
  const email = params.get("email") ?? "";

  const orders = useApi<Page<AdminOrderSummary>>(`/admin/orders${queryString({ status, needsReview, email, page, limit: LIMIT })}`);

  function update(next: Record<string, string | undefined>) {
    const sp = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) {
      if (v) sp.set(k, v);
      else sp.delete(k);
    }
    sp.delete("page"); // a new filter starts on page 1
    setParams(sp);
  }

  function onSearch(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const value = new FormData(e.currentTarget).get("email");
    update({ email: typeof value === "string" && value.trim() ? value.trim() : undefined });
  }

  const filtered = Boolean(status || needsReview || email);

  return (
    <>
      <PageHeader eyebrow="Sales" title="Orders" description="Every order, newest first. Open one to ship it, mark it delivered or cancel it." />

      <div className="toolbar">
        <div className="chips" role="group" aria-label="Filter by status">
          <button type="button" className={`chip${!status ? " active" : ""}`} aria-pressed={!status} onClick={() => update({ status: undefined })}>
            All
          </button>
          {ORDER_STATUSES.map((s) => (
            <button key={s} type="button" className={`chip${status === s ? " active" : ""}`} aria-pressed={status === s} onClick={() => update({ status: s })}>
              {statusLabel(s)}
            </button>
          ))}
        </div>
        <div className="toolbar-row">
          <label className="check">
            <input type="checkbox" checked={needsReview === true} onChange={(e) => update({ needsReview: e.target.checked ? "true" : undefined })} />
            Needs review only
          </label>
          <form className="search" onSubmit={onSearch} role="search" key={email}>
            <label className="sr-only" htmlFor="order-email">
              Customer email
            </label>
            <input id="order-email" name="email" type="email" placeholder="Customer email (exact)" defaultValue={email} />
            <button type="submit" className="btn">
              Search
            </button>
            {email && (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => update({ email: undefined })}
              >
                Clear
              </button>
            )}
          </form>
        </div>
      </div>

      {orders.status === "error" && <ErrorState error={orders.error} onRetry={orders.reload} />}

      <div className="card card-flush">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Order</th>
              <th scope="col">Date</th>
              <th scope="col">Customer</th>
              <th scope="col">Status</th>
              <th scope="col" className="num">
                Items
              </th>
              <th scope="col" className="num">
                Total
              </th>
            </tr>
          </thead>
          {!orders.data && orders.status === "loading" ? (
            <SkeletonRows cols={6} />
          ) : (
            <tbody className={orders.status === "loading" ? "is-reloading" : undefined}>
              {orders.data?.items.map((o) => (
                <tr key={o.id}>
                  <td>
                    <Link className="link mono" to={`/orders/${o.orderNumber}`}>
                      {o.orderNumber}
                    </Link>
                    {o.needsReview && (
                      <>
                        {" "}
                        <Pill tone="critical">Review</Pill>
                      </>
                    )}
                  </td>
                  <td className="nowrap">{formatDateTime(o.createdAt)}</td>
                  <td>
                    <span className="truncate">{o.email}</span>
                    {o.isGuest && <span className="muted small"> · guest</span>}
                  </td>
                  <td>
                    <StatusPill status={o.status} />
                  </td>
                  <td className="num">{formatNumber(o.itemCount)}</td>
                  <td className="num">{formatMoney(o.totalCents, o.currency)}</td>
                </tr>
              ))}
            </tbody>
          )}
        </table>
        {orders.data?.items.length === 0 && (
          <EmptyState title={filtered ? "No orders match these filters" : "No orders yet"}>{filtered && <Link to="/orders">Clear filters</Link>}</EmptyState>
        )}
      </div>
      {orders.data && <Pagination page={page} hasMore={orders.data.hasMore} />}
    </>
  );
}
