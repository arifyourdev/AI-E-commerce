import { useState } from "react";
import { api } from "../lib/api";
import { formatDateTime, formatDelta, formatNumber } from "../lib/format";
import { useApi, useMutation } from "../lib/hooks";
import { buildAdjustment, type AdjustBody, type AdjustDraft } from "../lib/stock";
import type { AdjustmentResult, Movement, MovementReason, Page, VariantStock } from "../lib/types";
import { Alert, ErrorState, Field, Modal, Spinner } from "./ui";

const REASON_LABELS: Record<MovementReason, string> = {
  INITIAL_STOCK: "Initial stock",
  RESTOCK: "Restock",
  ADJUSTMENT: "Adjustment",
  SALE: "Sale",
  REFUND_RESTOCK: "Returned (refund)",
};

/**
 * Restock or correct one variant's stock. The current level is loaded when the
 * dialog opens and sent back as `expectedStockOnHand`; if an order changed the
 * stock in the meantime the API answers 409 STOCK_CHANGED and the dialog
 * reloads the level instead of applying the change to a number nobody saw.
 */
export function StockDialog({
  variantId,
  title,
  onClose,
  onSaved,
}: {
  variantId: string | null;
  title: string;
  onClose: () => void;
  onSaved: (stock: VariantStock) => void;
}) {
  return (
    <Modal open={variantId !== null} title={title} onClose={onClose}>
      {variantId && <StockForm key={variantId} variantId={variantId} onSaved={onSaved} onCancel={onClose} />}
    </Modal>
  );
}

function StockForm({ variantId, onSaved, onCancel }: { variantId: string; onSaved: (stock: VariantStock) => void; onCancel: () => void }) {
  const stock = useApi<{ stock: VariantStock }>(`/admin/inventory/variants/${variantId}`);
  const movements = useApi<Page<Movement>>(`/admin/inventory/variants/${variantId}/movements?limit=8`);
  const [draft, setDraft] = useState<AdjustDraft>({ mode: "change", amount: "", reason: "RESTOCK", note: "" });
  const [localError, setLocalError] = useState<string | null>(null);
  const save = useMutation((body: AdjustBody) =>
    api<AdjustmentResult>(`/admin/inventory/variants/${variantId}/adjustments`, { method: "POST", body }),
  );

  if (stock.status === "error" && !stock.data) return <ErrorState error={stock.error} onRetry={stock.reload} />;
  if (!stock.data) return <Spinner />;
  const s = stock.data.stock;

  const preview = buildAdjustment(draft, s.stockOnHand);
  const after = "body" in preview ? s.stockOnHand + preview.body.delta : null;

  async function submit() {
    const built = buildAdjustment(draft, s.stockOnHand);
    if ("error" in built) {
      setLocalError(built.error);
      return;
    }
    setLocalError(null);
    const res = await save.run(built.body);
    if (res) {
      onSaved(res.stock);
      return;
    }
  }

  const changed = save.error?.code === "STOCK_CHANGED";
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      noValidate
    >
      <dl className="stock-summary">
        <div>
          <dt>On hand</dt>
          <dd>{formatNumber(s.stockOnHand)}</dd>
        </div>
        <div>
          <dt>Reserved</dt>
          <dd>{formatNumber(s.stockReserved)}</dd>
        </div>
        <div>
          <dt>Available</dt>
          <dd>{formatNumber(s.available)}</dd>
        </div>
      </dl>
      <p className="muted small">
        SKU <span className="mono">{s.sku}</span> · low-stock alert at {formatNumber(s.lowStockThreshold)} available. Reserved units belong to unpaid orders and cannot be
        removed.
      </p>

      <div className="segmented" role="group" aria-label="How to enter the change">
        <button type="button" aria-pressed={draft.mode === "change"} className={draft.mode === "change" ? "active" : ""} onClick={() => setDraft({ ...draft, mode: "change" })}>
          Add or remove
        </button>
        <button type="button" aria-pressed={draft.mode === "count"} className={draft.mode === "count" ? "active" : ""} onClick={() => setDraft({ ...draft, mode: "count" })}>
          Set counted quantity
        </button>
      </div>

      <div className="form-grid">
        <Field
          label={draft.mode === "change" ? "Change" : "Counted on hand"}
          hint={draft.mode === "change" ? "e.g. 20 to add, -3 to remove" : "The quantity physically on the shelf"}
        >
          {(p) => <input {...p} inputMode="numeric" value={draft.amount} onChange={(e) => setDraft({ ...draft, amount: e.target.value })} autoFocus />}
        </Field>
        <Field label="Reason">
          {(p) => (
            <select {...p} value={draft.reason} onChange={(e) => setDraft({ ...draft, reason: e.target.value as AdjustDraft["reason"] })}>
              <option value="RESTOCK">Restock (delivery received)</option>
              <option value="ADJUSTMENT">Adjustment (damage, loss, count)</option>
            </select>
          )}
        </Field>
        <Field label={draft.reason === "ADJUSTMENT" ? "Note (required)" : "Note (optional)"} className="span-2">
          {(p) => <input {...p} maxLength={500} value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} placeholder="e.g. PO-1042, 2 damaged in transit" />}
        </Field>
      </div>

      {after !== null && (
        <p className="preview">
          On hand after saving: <strong>{formatNumber(after)}</strong> ({"body" in preview && formatDelta(preview.body.delta)})
        </p>
      )}
      {localError && <Alert>{localError}</Alert>}
      {save.error && (
        <Alert title={changed ? "Stock changed meanwhile" : "Could not save"}>
          <p>{save.error.message}</p>
          {changed && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                save.reset();
                stock.reload();
                movements.reload();
              }}
            >
              Load the current stock
            </button>
          )}
        </Alert>
      )}

      <div className="modal-actions">
        <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={save.pending}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" disabled={save.pending || stock.status === "loading"}>
          {save.pending ? "Saving…" : "Save stock"}
        </button>
      </div>

      <h3 className="subhead">Recent movements</h3>
      {movements.data && movements.data.items.length === 0 && <p className="muted small">No movements yet.</p>}
      {movements.data && movements.data.items.length > 0 && (
        <table className="table table-compact">
          <thead>
            <tr>
              <th scope="col">When</th>
              <th scope="col">Reason</th>
              <th scope="col" className="num">
                Change
              </th>
              <th scope="col" className="num">
                After
              </th>
            </tr>
          </thead>
          <tbody>
            {movements.data.items.map((m) => (
              <tr key={m.id}>
                <td className="nowrap small">{formatDateTime(m.createdAt)}</td>
                <td className="small">
                  {REASON_LABELS[m.reason] ?? m.reason}
                  {m.note && <div className="muted">{m.note}</div>}
                </td>
                <td className={`num ${m.delta > 0 ? "delta-up" : "delta-down"}`}>{formatDelta(m.delta)}</td>
                <td className="num">{formatNumber(m.stockAfter)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </form>
  );
}
