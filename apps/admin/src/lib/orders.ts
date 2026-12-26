import type { AdminOrderDetail, AdminTargetStatus } from "./types";

export type OrderAction = {
  status: AdminTargetStatus;
  label: string;
  /** Destructive actions ask for confirmation and are styled as such. */
  danger: boolean;
  /** Why the action cannot be taken right now (shown instead of enabling it). */
  blockedReason?: string;
};

/**
 * The status changes an admin can make from the order's current state
 * (docs/09 state machine, admin column):
 *   PENDING_PAYMENT → CANCELLED (releases the reservation)
 *   PAID            → FULFILLED (blocked while the order is flagged for review)
 *   FULFILLED       → DELIVERED
 * The API enforces the same rules; this only decides which buttons to show.
 */
export function adminActions(order: Pick<AdminOrderDetail, "status" | "needsReview">): OrderAction[] {
  switch (order.status) {
    case "PENDING_PAYMENT":
      return [{ status: "CANCELLED", label: "Cancel order", danger: true }];
    case "PAID":
      return [
        {
          status: "FULFILLED",
          label: "Mark as shipped",
          danger: false,
          ...(order.needsReview ? { blockedReason: "Resolve the review flag before shipping." } : {}),
        },
      ];
    case "FULFILLED":
      return [{ status: "DELIVERED", label: "Mark as delivered", danger: false }];
    default:
      return [];
  }
}
