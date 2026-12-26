import { describe, expect, it } from "vitest";
import { adjustStockSchema, listMovementsSchema, lowStockSchema } from "../../src/modules/inventory/inventory.schemas.js";

const body = adjustStockSchema.body;

describe("adjustStockSchema", () => {
  it("accepts a restock and an explained adjustment", () => {
    expect(body.parse({ delta: 5, reason: "RESTOCK" })).toEqual({ delta: 5, reason: "RESTOCK" });
    expect(body.parse({ delta: -2, reason: "ADJUSTMENT", note: " damaged ", expectedStockOnHand: 7 })).toEqual({
      delta: -2,
      reason: "ADJUSTMENT",
      note: "damaged",
      expectedStockOnHand: 7,
    });
  });

  it.each([
    [{ delta: 0, reason: "RESTOCK" }, "delta"],
    [{ delta: 1.5, reason: "RESTOCK" }, "delta"],
    [{ delta: -1, reason: "RESTOCK" }, "delta"],
    [{ delta: 2_000_000, reason: "RESTOCK" }, "delta"],
    [{ delta: -1, reason: "ADJUSTMENT" }, "note"],
    [{ delta: 1, reason: "SALE" }, "reason"],
    [{ delta: 1, reason: "INITIAL_STOCK" }, "reason"],
    [{ delta: 1, reason: "RESTOCK", expectedStockOnHand: -1 }, "expectedStockOnHand"],
    [{ delta: 1, reason: "RESTOCK", stockReserved: 0 }, ""],
  ])("rejects %j (at %s)", (input, path) => {
    const result = body.safeParse(input);
    expect(result.success).toBe(false);
    expect(result.error!.issues.some((i) => i.path.join(".") === path)).toBe(true);
  });

  it("validates the variant ID", () => {
    expect(adjustStockSchema.params.safeParse({ id: "1; DROP TABLE x" }).success).toBe(false);
  });
});

describe("paging queries", () => {
  it("defaults page and limit and coerces query strings", () => {
    expect(lowStockSchema.query.parse({})).toEqual({ page: 1, limit: 50 });
    expect(listMovementsSchema.query.parse({ page: "2", limit: "10" })).toEqual({ page: 2, limit: 10 });
  });

  it("rejects limits above 100", () => {
    expect(lowStockSchema.query.safeParse({ limit: "500" }).success).toBe(false);
  });
});
