import type { FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { EmptyState, ErrorState, PageHeader, Pagination, Pill, SkeletonRows, usePageParam } from "../components/ui";
import { queryString } from "../lib/api";
import { formatDate, formatPriceRange } from "../lib/format";
import { useApi } from "../lib/hooks";
import type { AdminProductPage, ProductStatusFilter } from "../lib/types";

const LIMIT = 25;
const STATUSES: Array<{ value: ProductStatusFilter | undefined; label: string }> = [
  { value: undefined, label: "All (not deleted)" },
  { value: "active", label: "Active" },
  { value: "inactive", label: "Hidden" },
  { value: "deleted", label: "Deleted" },
];

export function ProductsPage() {
  const [params, setParams] = useSearchParams();
  const page = usePageParam();
  const q = params.get("q") ?? "";
  const status = STATUSES.find((s) => s.value && s.value === params.get("status"))?.value;
  const products = useApi<AdminProductPage>(`/admin/products${queryString({ q, status, page, limit: LIMIT })}`);

  function update(next: Record<string, string | undefined>) {
    const sp = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) {
      if (v) sp.set(k, v);
      else sp.delete(k);
    }
    sp.delete("page");
    setParams(sp);
  }

  function onSearch(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const value = new FormData(e.currentTarget).get("q");
    update({ q: typeof value === "string" && value.trim() ? value.trim() : undefined });
  }

  return (
    <>
      <PageHeader
        eyebrow="Catalog"
        title="Products"
        description="Create products, edit their details and variants, and hide or delete them."
        actions={
          <>
            <Link className="btn" to="/products/bulk">
              Add in bulk
            </Link>
            <Link className="btn btn-primary" to="/products/new">
              New product
            </Link>
          </>
        }
      />

      <div className="toolbar toolbar-inline">
        <div className="chips" role="group" aria-label="Filter by status">
          {STATUSES.map((s) => (
            <button
              key={s.label}
              type="button"
              className={`chip${status === s.value ? " active" : ""}`}
              aria-pressed={status === s.value}
              onClick={() => update({ status: s.value })}
            >
              {s.label}
            </button>
          ))}
        </div>
        <form className="search" onSubmit={onSearch} role="search" key={q}>
          <label className="sr-only" htmlFor="product-q">
            Search products
          </label>
          <input id="product-q" name="q" type="search" placeholder="Search by name" defaultValue={q} maxLength={100} />
          <button type="submit" className="btn">
            Search
          </button>
        </form>
      </div>

      {products.status === "error" && <ErrorState error={products.error} onRetry={products.reload} />}

      <div className="card card-flush">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col">Category</th>
              <th scope="col">Status</th>
              <th scope="col">Stock</th>
              <th scope="col" className="num">
                Price
              </th>
              <th scope="col">Created</th>
            </tr>
          </thead>
          {!products.data && products.status === "loading" ? (
            <SkeletonRows cols={6} />
          ) : (
            <tbody className={products.status === "loading" ? "is-reloading" : undefined}>
              {products.data?.items.map((p) => (
                <tr key={p.id}>
                  <td>
                    <div className="product-cell">
                      {p.image ? <img src={p.image.url} alt="" width={40} height={50} loading="lazy" /> : <span className="thumb-empty" aria-hidden="true" />}
                      <div>
                        <Link className="link" to={`/products/${p.id}`}>
                          {p.name}
                        </Link>
                        <div className="muted small mono">{p.slug}</div>
                      </div>
                    </div>
                  </td>
                  <td>{p.category?.name ?? <span className="muted">—</span>}</td>
                  <td>
                    {p.deletedAt ? <Pill tone="critical">Deleted</Pill> : p.isActive ? <Pill tone="good">Active</Pill> : <Pill>Hidden</Pill>}
                  </td>
                  <td>{p.inStock ? <span>In stock</span> : <Pill tone="warning">Sold out</Pill>}</td>
                  <td className="num">{formatPriceRange(p.priceRange)}</td>
                  <td className="nowrap">{formatDate(p.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          )}
        </table>
        {products.data?.items.length === 0 && (
          <EmptyState title={q || status ? "No products match" : "No products yet"}>
            <Link className="btn btn-primary" to="/products/new">
              Create a product
            </Link>
          </EmptyState>
        )}
      </div>
      {products.data && <Pagination page={page} hasMore={products.data.hasMore} />}
    </>
  );
}
