import { describe, expect, it, vi } from "vitest";
import { canonicalJson, parseIdempotencyKey, requestHash } from "../../src/common/idempotency/idempotency.js";
import { sha256Hex } from "../../src/common/security/tokens.js";
import { FakeClock } from "../../src/common/time/clock.js";
import { expireReservations } from "../../src/jobs/expire-reservations.job.js";
import {
  canTransition,
  canView,
  computeTotals,
  generateOrderNumber,
  ORDER_NUMBER_PATTERN,
  ORDER_STATUSES,
  TRANSITIONS,
} from "../../src/modules/orders/index.js";
import { adminUpdateStatusSchema, checkoutSchema, lookupSchema } from "../../src/modules/orders/orders.schemas.js";

describe("order state machine (ORD-2)", () => {
  it("allows exactly the documented moves", () => {
    const allowed = ORDER_STATUSES.flatMap((from) => ORDER_STATUSES.filter((to) => canTransition(from, to)).map((to) => `${from}→${to}`));
    expect(allowed.sort()).toEqual(
      [
        "PENDING_PAYMENT→CAPTURING",
        "PENDING_PAYMENT→CANCELLED",
        "PENDING_PAYMENT→EXPIRED",
        "CAPTURING→PAID",
        "CAPTURING→PENDING_PAYMENT",
        "PAID→FULFILLED",
        "PAID→REFUNDED",
        "FULFILLED→DELIVERED",
        "FULFILLED→REFUNDED",
      ].sort(),
    );
  });

  it("has no way out of the final states", () => {
    for (const s of ["DELIVERED", "CANCELLED", "EXPIRED", "REFUNDED"] as const) expect(TRANSITIONS[s]).toEqual([]);
  });

  it("never lets an unpaid order skip payment", () => {
    expect(canTransition("PENDING_PAYMENT", "PAID")).toBe(false);
    expect(canTransition("PENDING_PAYMENT", "FULFILLED")).toBe(false);
    expect(canTransition("CAPTURING", "EXPIRED")).toBe(false); // expiry cannot race a capture
  });
});

describe("order numbers (ORD-7)", () => {
  it("match the database format and avoid look-alike characters", () => {
    for (let i = 0; i < 500; i++) {
      const n = generateOrderNumber();
      expect(n).toMatch(ORDER_NUMBER_PATTERN);
      expect(n.slice(4)).not.toMatch(/[01ILOU]/);
    }
  });

  it("are not sequential (10,000 draws, no repeats)", () => {
    expect(new Set(Array.from({ length: 10_000 }, generateOrderNumber)).size).toBe(10_000);
  });
});

describe("computeTotals (A13: flat shipping and tax)", () => {
  it("adds flat shipping and tax rounded half up, in integer cents", () => {
    expect(computeTotals(10_000, { shippingFlatCents: 500, taxRateBps: 825 })).toEqual({
      subtotalCents: 10_000,
      shippingCents: 500,
      taxCents: 825,
      totalCents: 11_325,
    });
    // 1999 × 8.25% = 164.9175 → 165
    expect(computeTotals(1999, { shippingFlatCents: 0, taxRateBps: 825 }).taxCents).toBe(165);
    // exactly half a cent rounds up: 2 × 25% = 0.5 → 1
    expect(computeTotals(2, { shippingFlatCents: 0, taxRateBps: 2500 }).taxCents).toBe(1);
    expect(computeTotals(1, { shippingFlatCents: 0, taxRateBps: 2500 }).taxCents).toBe(0);
  });
});

describe("idempotency helpers (ORD-5)", () => {
  it("requires a well-formed Idempotency-Key", () => {
    expect(parseIdempotencyKey("3f1c0b2e-6a5d-4c1e-9b7f-2a8d4e6f1a90")).toBe("3f1c0b2e-6a5d-4c1e-9b7f-2a8d4e6f1a90");
    expect(() => parseIdempotencyKey(undefined)).toThrow(expect.objectContaining({ code: "IDEMPOTENCY_KEY_REQUIRED" }));
    expect(() => parseIdempotencyKey("short")).toThrow(expect.objectContaining({ code: "IDEMPOTENCY_KEY_INVALID" }));
    expect(() => parseIdempotencyKey("has spaces in it")).toThrow(expect.objectContaining({ code: "IDEMPOTENCY_KEY_INVALID" }));
  });

  it("hashes equal bodies equally regardless of key order", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { f: 1, e: 2 }] } })).toBe('{"a":{"c":[3,{"e":2,"f":1}],"d":2},"b":1}');
    expect(requestHash({ x: 1, y: 2 })).toBe(requestHash({ y: 2, x: 1 }));
    expect(requestHash({ x: 1 })).not.toBe(requestHash({ x: 2 }));
  });
});

describe("checkout schema", () => {
  const address = { name: "Ada", line1: "1 Main St", city: "Springfield", postalCode: "12345", country: "us" };

  it("normalises email and country and turns empty optional fields into null", () => {
    expect(checkoutSchema.body.parse({ email: " Ada@Example.COM ", shippingAddress: { ...address, line2: "" } })).toEqual({
      email: "ada@example.com",
      shippingAddress: { ...address, country: "US", line2: null, region: null },
      phone: null,
    });
  });

  it.each([
    [{ shippingAddress: { ...address, country: "USA" } }, "shippingAddress.country"],
    [{ shippingAddress: { ...address, postalCode: "<script>" } }, "shippingAddress.postalCode"],
    [{ shippingAddress: { ...address, name: "" } }, "shippingAddress.name"],
    [{ email: "not-an-email", shippingAddress: address }, "email"],
    [{ shippingAddress: address, totalCents: 1 }, ""],
    [{ shippingAddress: address, phone: "call me" }, "phone"],
  ])("rejects %j at %s", (input, path) => {
    const r = checkoutSchema.body.safeParse(input);
    expect(r.success).toBe(false);
    expect(r.error!.issues.some((i) => i.path.join(".") === path)).toBe(true);
  });

  it("upper-cases order numbers and lets admins set only FULFILLED, DELIVERED or CANCELLED", () => {
    expect(lookupSchema.body.parse({ orderNumber: "ord-7kq29xhm", email: "A@B.co" })).toEqual({ orderNumber: "ORD-7KQ29XHM", email: "a@b.co" });
    expect(adminUpdateStatusSchema.body.safeParse({ status: "PAID" }).success).toBe(false);
    expect(adminUpdateStatusSchema.body.safeParse({ status: "REFUNDED" }).success).toBe(false);
    expect(adminUpdateStatusSchema.body.safeParse({ status: "FULFILLED" }).success).toBe(true);
  });
});

describe("canView (who may see an order)", () => {
  const secret = "s".repeat(43);
  const guestOrder = { userId: null, guestAccessTokenHash: sha256Hex(secret) };
  const customerOrder = { userId: "user-1", guestAccessTokenHash: null };

  it("lets the owning customer and the guest holding the secret see their order, nobody else", () => {
    expect(canView(customerOrder, { userId: "user-1" })).toBe(true);
    expect(canView(customerOrder, { userId: "user-2" })).toBe(false);
    expect(canView(customerOrder, {})).toBe(false);
    expect(canView(guestOrder, { guestAccessToken: secret })).toBe(true);
    expect(canView(guestOrder, { guestAccessToken: "x".repeat(43) })).toBe(false);
    expect(canView(guestOrder, { userId: "user-1" })).toBe(false);
  });
});

describe("expireReservations job loop (ORD-6)", () => {
  it("expires batches until a short batch, counting only orders that really expired", async () => {
    const batches = [Array.from({ length: 100 }, (_, i) => `o${i}`), ["late-1", "paid-meanwhile"]];
    const orders = { findExpiredIds: vi.fn(async () => batches.shift() ?? []) };
    const lifecycle = { expire: vi.fn(async (id: string) => id !== "paid-meanwhile") };
    expect(await expireReservations(orders, lifecycle, new FakeClock(new Date()))).toBe(101);
    expect(orders.findExpiredIds).toHaveBeenCalledTimes(2);
  });

  it("stops when the worker is shutting down", async () => {
    const controller = new AbortController();
    controller.abort();
    const orders = { findExpiredIds: vi.fn(async () => ["a"]) };
    expect(await expireReservations(orders, { expire: vi.fn() }, new FakeClock(new Date()), controller.signal)).toBe(0);
    expect(orders.findExpiredIds).not.toHaveBeenCalled();
  });
});
