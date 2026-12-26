import { useState } from "react";
import { Link, useParams } from "react-router";
import { Alert, ErrorState, Field, Modal, PageHeader, Pill, Spinner, StatusPill } from "../components/ui";
import { api } from "../lib/api";
import { formatDateTime, formatMoney, formatNumber, statusLabel } from "../lib/format";
import { useApi, useMutation } from "../lib/hooks";
import { adminActions, type OrderAction } from "../lib/orders";
import type { AdminOrderDetail } from "../lib/types";

const ACTOR_LABELS: Record<string, string> = {
  SYSTEM: "System",
  CUSTOMER: "Customer",
  GUEST: "Guest",
  ADMIN: "Admin",
  PAYMENT_PROVIDER: "Payment provider",
};

export function OrderDetailPage() {
  const { orderNumber = "" } = useParams();
  const res = useApi<{ order: AdminOrderDetail }>(`/admin/orders/${encodeURIComponent(orderNumber)}`);
  const [order, setOrder] = useState<AdminOrderDetail | null>(null);
  const [action, setAction] = useState<OrderAction | null>(null);
  const [done, setDone] = useState<string | null>(null);

  // A status change returns the updated order; show it without a second request.
  const current = order && order.orderNumber === res.data?.order.orderNumber ? order : res.data?.order;

  if (res.status === "error" && !current) {
    return (
      <>
        <PageHeader title={orderNumber} back={{ to: "/orders", label: "Orders" }} />
        <ErrorState error={res.error} onRetry={res.reload} />
      </>
    );
  }
  if (!current) {
    return (
      <div className="card-loading">
        <Spinner />
      </div>
    );
  }

  const o = current;
  const actions = adminActions(o);
  const a = o.shippingAddress;

  return (
    <>
      <PageHeader
        back={{ to: "/orders", label: "Orders" }}
        eyebrow={`Placed ${formatDateTime(o.createdAt)}`}
        title={
          <span className="title-with-pill">
            <span className="mono">{o.orderNumber}</span> <StatusPill status={o.status} />
          </span>
        }
        actions={actions.map((act) => (
          <button
            key={act.status}
            type="button"
            className={`btn ${act.danger ? "btn-danger" : "btn-primary"}`}
            disabled={Boolean(act.blockedReason)}
            title={act.blockedReason}
            onClick={() => {
              setDone(null);
              setAction(act);
            }}
          >
            {act.label}
          </button>
        ))}
      />

      {done && (
        <Alert tone="good" title="Order updated">
          {done}
        </Alert>
      )}
      {o.needsReview && (
        <Alert tone="warning" title="Flagged for review">
          <p>{o.reviewReason ?? "This order needs a manual check before it can ship."}</p>
        </Alert>
      )}
      {o.status === "PENDING_PAYMENT" && o.reservationExpiresAt && (
        <Alert tone="info">Stock is reserved until {formatDateTime(o.reservationExpiresAt)}. If it is not paid by then, the order expires and the stock is released.</Alert>
      )}

      <div className="detail-grid">
        <div className="stack">
          <section className="card card-flush">
            <header className="card-header card-header-pad">
              <h2>Items</h2>
              <span className="muted small">{formatNumber(o.items.reduce((n, i) => n + i.quantity, 0))} units</span>
            </header>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Product</th>
                  <th scope="col">SKU</th>
                  <th scope="col" className="num">
                    Price
                  </th>
                  <th scope="col" className="num">
                    Qty
                  </th>
                  <th scope="col" className="num">
                    Total
                  </th>
                </tr>
              </thead>
              <tbody>
                {o.items.map((i) => (
                  <tr key={i.variantId}>
                    <td>
                      <Link className="link" to={`/products/${i.productId}`}>
                        {i.productName}
                      </Link>
                      <div className="muted small">{i.variantLabel}</div>
                    </td>
                    <td className="mono small">{i.sku}</td>
                    <td className="num">{formatMoney(i.unitPriceCents, o.currency)}</td>
                    <td className="num">{formatNumber(i.quantity)}</td>
                    <td className="num">{formatMoney(i.lineTotalCents, o.currency)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={4}>Subtotal</td>
                  <td className="num">{formatMoney(o.subtotalCents, o.currency)}</td>
                </tr>
                <tr>
                  <td colSpan={4}>Shipping</td>
                  <td className="num">{formatMoney(o.shippingCents, o.currency)}</td>
                </tr>
                <tr>
                  <td colSpan={4}>Tax</td>
                  <td className="num">{formatMoney(o.taxCents, o.currency)}</td>
                </tr>
                <tr className="total-row">
                  <td colSpan={4}>Total</td>
                  <td className="num">{formatMoney(o.totalCents, o.currency)}</td>
                </tr>
              </tfoot>
            </table>
          </section>

          <section className="card">
            <header className="card-header">
              <h2>History</h2>
            </header>
            <ol className="timeline">
              {[...o.history].reverse().map((h, idx) => (
                <li key={`${h.at}-${idx}`}>
                  <span className="timeline-dot" aria-hidden="true" />
                  <div>
                    <p>
                      <strong>{statusLabel(h.toStatus)}</strong>
                      {h.fromStatus && <span className="muted"> from {statusLabel(h.fromStatus)}</span>}
                    </p>
                    <p className="muted small">
                      {formatDateTime(h.at)} · {ACTOR_LABELS[h.actor] ?? h.actor}
                    </p>
                    {h.note && <p className="note">“{h.note}”</p>}
                  </div>
                </li>
              ))}
            </ol>
          </section>
        </div>

        <aside className="stack">
          <section className="card">
            <header className="card-header">
              <h2>Customer</h2>
            </header>
            <p className="break">{o.email}</p>
            <p className="muted small">{o.isGuest ? "Guest checkout" : "Registered customer"}</p>
            {o.phone && <p className="small">{o.phone}</p>}
            <p className="small">
              <Link className="link" to={`/orders?email=${encodeURIComponent(o.email)}`}>
                Other orders from this email
              </Link>
            </p>
          </section>
          <section className="card">
            <header className="card-header">
              <h2>Ship to</h2>
            </header>
            <address>
              {a.name}
              <br />
              {a.line1}
              {a.line2 && (
                <>
                  <br />
                  {a.line2}
                </>
              )}
              <br />
              {a.city}
              {a.region ? `, ${a.region}` : ""} {a.postalCode}
              <br />
              {a.country}
            </address>
          </section>
          <section className="card">
            <header className="card-header">
              <h2>Payment</h2>
            </header>
            <dl className="dl">
              <dt>Paid</dt>
              <dd>{o.paidAt ? formatDateTime(o.paidAt) : "Not paid"}</dd>
              {o.fulfilledAt && (
                <>
                  <dt>Shipped</dt>
                  <dd>{formatDateTime(o.fulfilledAt)}</dd>
                </>
              )}
              {o.deliveredAt && (
                <>
                  <dt>Delivered</dt>
                  <dd>{formatDateTime(o.deliveredAt)}</dd>
                </>
              )}
              {o.cancelledAt && (
                <>
                  <dt>Cancelled</dt>
                  <dd>{formatDateTime(o.cancelledAt)}</dd>
                </>
              )}
              {o.refundedAt && (
                <>
                  <dt>Refunded</dt>
                  <dd>{formatDateTime(o.refundedAt)}</dd>
                </>
              )}
            </dl>
            {o.needsReview && <Pill tone="critical">Needs review</Pill>}
          </section>
        </aside>
      </div>

      <StatusDialog
        order={o}
        action={action}
        onClose={() => setAction(null)}
        onDone={(updated, label) => {
          setOrder(updated);
          setAction(null);
          setDone(`${label}: the order is now ${statusLabel(updated.status).toLowerCase()}.`);
        }}
        onConflict={() => {
          setAction(null);
          setOrder(null);
          res.reload();
        }}
      />
    </>
  );
}

function StatusDialog({
  order,
  action,
  onClose,
  onDone,
  onConflict,
}: {
  order: AdminOrderDetail;
  action: OrderAction | null;
  onClose: () => void;
  onDone: (order: AdminOrderDetail, label: string) => void;
  onConflict: () => void;
}) {
  const [note, setNote] = useState("");
  const save = useMutation((status: string, n: string) =>
    api<{ order: AdminOrderDetail }>(`/admin/orders/${encodeURIComponent(order.orderNumber)}/status`, {
      method: "POST",
      body: { status, ...(n.trim() ? { note: n.trim() } : {}) },
    }),
  );

  if (!action) return null;

  async function submit() {
    if (!action) return;
    const res = await save.run(action.status, note);
    if (res) {
      setNote("");
      onDone(res.order, action.label);
    }
  }

  const conflict = save.error?.status === 409;
  return (
    <Modal
      open
      title={`${action.label}?`}
      onClose={() => {
        save.reset();
        onClose();
      }}
    >
      <p>
        Order <strong className="mono">{order.orderNumber}</strong> will change from <strong>{statusLabel(order.status)}</strong> to{" "}
        <strong>{statusLabel(action.status)}</strong>.
        {action.status === "CANCELLED" && " The reserved stock is released. This cannot be undone."}
      </p>
      <Field label="Note (optional)" hint="Kept in the order history, e.g. a tracking number.">
        {(p) => <textarea {...p} rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
      </Field>
      {save.error && (
        <Alert title={conflict ? "The order changed" : "Could not update the order"}>
          <p>{save.error.message}</p>
          {conflict && (
            <button type="button" className="btn btn-sm" onClick={onConflict}>
              Reload the order
            </button>
          )}
        </Alert>
      )}
      <div className="modal-actions">
        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={save.pending}>
          Keep as is
        </button>
        <button type="button" className={`btn ${action.danger ? "btn-danger" : "btn-primary"}`} onClick={() => void submit()} disabled={save.pending}>
          {save.pending ? "Saving…" : action.label}
        </button>
      </div>
    </Modal>
  );
}
