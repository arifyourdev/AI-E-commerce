import type { AdjustmentReason } from "./types";

/**
 * The stock adjustment form. Admins enter either a change ("+20", "-3") or the
 * counted quantity on the shelf; both become a delta. `expectedStockOnHand`
 * carries the value the admin saw, so the API answers 409 STOCK_CHANGED
 * instead of applying a change on top of a sale that happened meanwhile.
 */
export type AdjustMode = "change" | "count";
export type AdjustDraft = { mode: AdjustMode; amount: string; reason: AdjustmentReason; note: string };
export type AdjustBody = { delta: number; reason: AdjustmentReason; note?: string; expectedStockOnHand: number };

export function buildAdjustment(draft: AdjustDraft, stockOnHand: number): { body: AdjustBody } | { error: string } {
  const text = draft.amount.trim().replace(/^\+/, "").replace("−", "-");
  if (!/^-?\d{1,7}$/.test(text)) {
    return { error: draft.mode === "count" ? "Enter the counted quantity, e.g. 42." : "Enter a whole number, e.g. 20 or -3." };
  }
  const value = Number(text);
  if (draft.mode === "count" && value < 0) return { error: "A counted quantity cannot be negative." };
  const delta = draft.mode === "count" ? value - stockOnHand : value;
  if (delta === 0) return { error: draft.mode === "count" ? "The count matches the current stock; nothing to change." : "The change cannot be 0." };
  if (draft.reason === "RESTOCK" && delta < 0) return { error: "A restock adds stock. Use Adjustment to remove stock." };
  const note = draft.note.trim();
  if (draft.reason === "ADJUSTMENT" && !note) return { error: "Explain the adjustment in the note (e.g. damaged, stock count)." };
  if (note.length > 500) return { error: "The note can be at most 500 characters." };
  return { body: { delta, reason: draft.reason, ...(note ? { note } : {}), expectedStockOnHand: stockOnHand } };
}
