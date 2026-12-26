import { randomInt } from "node:crypto";

export const ORDER_STATUSES = [
  "PENDING_PAYMENT",
  "CAPTURING",
  "PAID",
  "FULFILLED",
  "DELIVERED",
  "CANCELLED",
  "EXPIRED",
  "REFUNDED",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export type StatusActor = "SYSTEM" | "CUSTOMER" | "GUEST" | "ADMIN" | "PAYMENT_PROVIDER";

/**
 * ORD-2: the only allowed moves. Every status change in the code goes
 * through assertTransition() and a conditional UPDATE (WHERE status IN …).
 *
 *   PENDING_PAYMENT → CAPTURING → PAID → FULFILLED → DELIVERED
 *   CAPTURING → PENDING_PAYMENT          (capture declined; buyer may retry)
 *   PENDING_PAYMENT → CANCELLED | EXPIRED
 *   PAID | FULFILLED → REFUNDED
 */
export const TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  PENDING_PAYMENT: ["CAPTURING", "CANCELLED", "EXPIRED"],
  CAPTURING: ["PAID", "PENDING_PAYMENT"],
  PAID: ["FULFILLED", "REFUNDED"],
  FULFILLED: ["DELIVERED", "REFUNDED"],
  DELIVERED: [],
  CANCELLED: [],
  EXPIRED: [],
  REFUNDED: [],
};

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Guards against a programming error: asking the repository for a move the machine does not allow. */
export function assertTransitions(from: readonly OrderStatus[], to: OrderStatus): void {
  for (const f of from) {
    if (!canTransition(f, to)) throw new Error(`order state machine: ${f} → ${to} is not a valid transition`);
  }
}

/** Timestamp column set when an order ENTERS a status. */
export const STATUS_TIMESTAMP: Partial<Record<OrderStatus, "paidAt" | "fulfilledAt" | "deliveredAt" | "cancelledAt" | "refundedAt">> = {
  PAID: "paidAt",
  FULFILLED: "fulfilledAt",
  DELIVERED: "deliveredAt",
  CANCELLED: "cancelledAt",
  EXPIRED: "cancelledAt",
  REFUNDED: "refundedAt",
};

/** States in which the order holds reserved stock. */
export const HOLDS_RESERVATION: readonly OrderStatus[] = ["PENDING_PAYMENT", "CAPTURING"];

/**
 * Digits and upper-case letters without look-alikes (0/O, 1/I/L) and without
 * U: 30 symbols, 8 positions → 6.6 × 10^11 numbers. Matches the database
 * CHECK ^ORD-[0-9A-Z]{8}$. Read aloud or typed from an e-mail without confusion.
 */
const ORDER_NUMBER_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";

export function generateOrderNumber(): string {
  let out = "ORD-";
  for (let i = 0; i < 8; i++) out += ORDER_NUMBER_ALPHABET[randomInt(ORDER_NUMBER_ALPHABET.length)];
  return out;
}

export const ORDER_NUMBER_PATTERN = /^ORD-[0-9A-Z]{8}$/;
