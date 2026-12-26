import { describe, expect, it, vi } from "vitest";
import { deleteAbandonedGuestCarts, GUEST_CART_TTL_MS } from "../../src/jobs/cleanup-guest-carts.job.js";
import { addItemSchema, updateItemSchema } from "../../src/modules/cart/cart.schemas.js";
import { buildCartView, MAX_CART_LINES, planMerge, type CartRepository, type VariantDetails } from "../../src/modules/cart/index.js";

const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, "0")}`;

function details(n: number, overrides: Partial<VariantDetails> = {}): VariantDetails {
  return {
    variantId: id(n),
    productId: id(1000 + n),
    productSlug: `p-${n}`,
    productName: `Product ${n}`,
    sku: `SKU-${n}`,
    options: [{ name: "Size", value: "M" }],
    image: null,
    priceCents: 1000 * n,
    compareAtPriceCents: null,
    sellable: true,
    ...overrides,
  };
}
const detailMap = (...ds: VariantDetails[]) => new Map(ds.map((d) => [d.variantId, d]));

describe("buildCartView (CART-2: fresh prices and stock on every view)", () => {
  it("computes line totals, item count, subtotal and the checkout flag", () => {
    const view = buildCartView(
      [
        { variantId: id(1), quantity: 2 },
        { variantId: id(2), quantity: 1 },
      ],
      detailMap(details(1), details(2)),
      new Map([
        [id(1), 5],
        [id(2), 1],
      ]),
    );
    expect(view.items.map((i) => [i.sku, i.quantity, i.lineTotalCents, i.status])).toEqual([
      ["SKU-1", 2, 2000, "OK"],
      ["SKU-2", 1, 2000, "OK"],
    ]);
    expect(view).toMatchObject({ itemCount: 3, subtotalCents: 4000, currency: "USD", canCheckout: true });
    expect(view.items[0]).not.toHaveProperty("availableQuantity");
  });

  it("flags lines with too little stock (exposing the available count) and unavailable lines", () => {
    const view = buildCartView(
      [
        { variantId: id(1), quantity: 4 },
        { variantId: id(2), quantity: 1 },
      ],
      detailMap(details(1), details(2, { sellable: false })),
      new Map([[id(1), 3]]),
    );
    expect(view.items[0]).toMatchObject({ status: "INSUFFICIENT_STOCK", availableQuantity: 3 });
    expect(view.items[1]).toMatchObject({ status: "UNAVAILABLE" });
    expect(view.subtotalCents).toBe(4000); // unavailable line not counted
    expect(view.canCheckout).toBe(false);
  });

  it("an empty cart cannot be checked out", () => {
    expect(buildCartView([], new Map(), new Map()).canCheckout).toBe(false);
  });
});

describe("planMerge (CART-4)", () => {
  it("sums quantities limited to available stock, and adds guest-only lines", () => {
    const plan = planMerge(
      [{ variantId: id(1), quantity: 2 }],
      [
        { variantId: id(1), quantity: 5 },
        { variantId: id(2), quantity: 1 },
      ],
      detailMap(details(1), details(2)),
      new Map([
        [id(1), 4],
        [id(2), 9],
      ]),
    );
    expect(plan.set).toEqual([
      { variantId: id(1), quantity: 4 },
      { variantId: id(2), quantity: 1 },
    ]);
    expect(plan.warnings).toEqual([expect.objectContaining({ code: "QUANTITY_LIMITED", variantId: id(1), requested: 7, quantity: 4 })]);
  });

  it("never reduces what the user already had, even if stock has dropped", () => {
    const plan = planMerge(
      [{ variantId: id(1), quantity: 3 }],
      [{ variantId: id(1), quantity: 2 }],
      detailMap(details(1)),
      new Map([[id(1), 1]]),
    );
    expect(plan.set).toEqual([]); // stays 3; the view will flag it
    expect(plan.warnings[0]).toMatchObject({ code: "QUANTITY_LIMITED", requested: 5, quantity: 3 });
  });

  it("drops unavailable, sold-out and over-the-limit guest lines with a warning each", () => {
    const userLines = Array.from({ length: MAX_CART_LINES - 1 }, (_, i) => ({ variantId: id(100 + i), quantity: 1 }));
    const plan = planMerge(
      userLines,
      [
        { variantId: id(1), quantity: 1 }, // not for sale
        { variantId: id(2), quantity: 1 }, // sold out
        { variantId: id(3), quantity: 1 }, // takes the last free line
        { variantId: id(4), quantity: 1 }, // cart full
      ],
      detailMap(details(1, { sellable: false }), details(2), details(3), details(4)),
      new Map([
        [id(2), 0],
        [id(3), 5],
        [id(4), 5],
      ]),
    );
    expect(plan.set).toEqual([{ variantId: id(3), quantity: 1 }]);
    expect(plan.warnings.map((w) => [w.code, w.variantId, "reason" in w ? w.reason : ""])).toEqual([
      ["ITEM_REMOVED", id(1), "UNAVAILABLE"],
      ["ITEM_REMOVED", id(2), "OUT_OF_STOCK"],
      ["ITEM_REMOVED", id(4), "CART_FULL"],
    ]);
  });

  it("caps a merged line at 99", () => {
    const plan = planMerge(
      [{ variantId: id(1), quantity: 60 }],
      [{ variantId: id(1), quantity: 60 }],
      detailMap(details(1)),
      new Map([[id(1), 1000]]),
    );
    expect(plan.set).toEqual([{ variantId: id(1), quantity: 99 }]);
  });
});

describe("cart schemas", () => {
  it("defaults quantity to 1 and lower-cases the variant ID", () => {
    expect(addItemSchema.body.parse({ variantId: id(1).toUpperCase() })).toEqual({ variantId: id(1), quantity: 1 });
  });

  it.each([0, -1, 100, 1.5, "2"])("rejects quantity %j", (quantity) => {
    expect(addItemSchema.body.safeParse({ variantId: id(1), quantity }).success).toBe(false);
    expect(updateItemSchema.body.safeParse({ quantity }).success).toBe(false);
  });

  it("rejects unknown fields such as a client-supplied price (CART-2)", () => {
    expect(addItemSchema.body.safeParse({ variantId: id(1), quantity: 1, priceCents: 1 }).success).toBe(false);
  });
});

describe("cleanup-guest-carts job (CART-5)", () => {
  it("deletes in batches with a 30-day cutoff until a batch comes back short", async () => {
    const calls: Date[] = [];
    const remaining = [1000, 1000, 3];
    const carts = {
      deleteAbandonedGuestCarts: vi.fn(async (cutoff: Date) => {
        calls.push(cutoff);
        return remaining.shift() ?? 0;
      }),
    } as unknown as CartRepository;
    const now = new Date("2026-12-18T00:00:00Z");
    expect(await deleteAbandonedGuestCarts(carts, now)).toBe(2003);
    expect(calls).toHaveLength(3);
    expect(calls[0]!.getTime()).toBe(now.getTime() - GUEST_CART_TTL_MS);
  });
});
