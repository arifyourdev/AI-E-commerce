import { useState } from "react";
import { Link } from "react-router";
import { StockDialog } from "../components/stock-dialog";
import { Alert, EmptyState, ErrorState, PageHeader, Pagination, Pill, SkeletonRows, usePageParam } from "../components/ui";
import { formatNumber, signatureLabel } from "../lib/format";
import { useApi } from "../lib/hooks";
import type { Page, VariantStock } from "../lib/types";

const LIMIT = 50;

export function InventoryPage() {
  const page = usePageParam();
  const low = useApi<Page<VariantStock>>(`/admin/inventory/low-stock?page=${page}&limit=${LIMIT}`);
  const [target, setTarget] = useState<VariantStock | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  return (
    <>
      <PageHeader
        eyebrow="Stock"
        title="Inventory"
        description="Active variants at or below their low-stock alert level, fewest available first. Restock or correct them here; every change is recorded."
      />
      {notice && <Alert tone="good">{notice}</Alert>}
      {low.status === "error" && <ErrorState error={low.error} onRetry={low.reload} />}

      <div className="card card-flush">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col">SKU</th>
              <th scope="col" className="num">
                On hand
              </th>
              <th scope="col" className="num">
                Reserved
              </th>
              <th scope="col" className="num">
                Available
              </th>
              <th scope="col" className="num">
                Alert at
              </th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          {!low.data && low.status === "loading" ? (
            <SkeletonRows cols={7} />
          ) : (
            <tbody className={low.status === "loading" ? "is-reloading" : undefined}>
              {low.data?.items.map((v) => (
                <tr key={v.variantId}>
                  <td>
                    <Link className="link" to={`/products/${v.productId}`}>
                      {v.productName}
                    </Link>
                    {v.optionSignature && <div className="muted small">{signatureLabel(v.optionSignature)}</div>}
                  </td>
                  <td className="mono small">{v.sku}</td>
                  <td className="num">{formatNumber(v.stockOnHand)}</td>
                  <td className="num">{formatNumber(v.stockReserved)}</td>
                  <td className="num">
                    <Pill tone={v.available === 0 ? "critical" : "warning"}>{v.available === 0 ? "Sold out" : formatNumber(v.available)}</Pill>
                  </td>
                  <td className="num">{formatNumber(v.lowStockThreshold)}</td>
                  <td className="row-actions">
                    <button type="button" className="btn btn-sm btn-primary" onClick={() => (setNotice(null), setTarget(v))}>
                      Restock
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          )}
        </table>
        {low.data?.items.length === 0 && <EmptyState title="Nothing is running low">Every active variant has more stock available than its alert level.</EmptyState>}
      </div>
      {low.data && <Pagination page={page} hasMore={low.data.hasMore} />}

      <StockDialog
        variantId={target?.variantId ?? null}
        title={target ? `Stock · ${target.productName}${target.optionSignature ? ` (${signatureLabel(target.optionSignature)})` : ""}` : "Stock"}
        onClose={() => setTarget(null)}
        onSaved={(s) => {
          setTarget(null);
          setNotice(`Stock saved for ${s.sku}: ${formatNumber(s.available)} available.`);
          low.reload();
        }}
      />
    </>
  );
}
