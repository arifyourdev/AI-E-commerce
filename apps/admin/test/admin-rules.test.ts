import { describe, expect, it } from "vitest";
import { ApiError, queryString } from "../src/lib/api";
import { flattenCategories } from "../src/lib/categories";
import { centsToInput, formatDelta, parseDollars, signatureLabel, statusLabel, statusTone, variantLabel } from "../src/lib/format";
import { adminActions } from "../src/lib/orders";
import { productChanges, type DetailsDraft } from "../src/lib/product-edit";
import {
  buildCreateProductBody,
  cleanOptions,
  draftForNewColour,
  skuBase,
  combinations,
  renameSkus,
  splitValues,
  suggestSku,
  syncVariants,
  type ProductDraft,
} from "../src/lib/product-form";
import { buildAdjustment } from "../src/lib/stock";
import { ORDER_STATUSES } from "../src/lib/types";

describe("parseDollars / centsToInput (money stays in integer cents)", () => {
  it.each([
    ["12", 1200],
    ["12.5", 1250],
    ["12.50", 1250],
    ["0.07", 7],
    ["$1,299.99", 129999],
    [" 19.99 ", 1999],
    ["12.", 1200],
  ])("%j → %i", (input, cents) => {
    expect(parseDollars(input)).toBe(cents);
  });

  it.each(["", "abc", "-1", "1.999", "1e3", "12.3.4", "$", "99999999"])("rejects %j", (input) => {
    expect(parseDollars(input)).toBeNull();
  });

  it("avoids floating-point drift (0.29 * 100 = 28.999…)", () => {
    expect(parseDollars("0.29")).toBe(29);
    expect(parseDollars("1.13")).toBe(113);
  });

  it("round-trips through the input format", () => {
    for (const cents of [0, 7, 1250, 129999]) expect(parseDollars(centsToInput(cents))).toBe(cents);
    expect(centsToInput(null)).toBe("");
  });
});

describe("format helpers", () => {
  it("labels variants and signatures", () => {
    expect(variantLabel({ Color: "Black", Size: "M" })).toBe("Color: Black / Size: M");
    expect(variantLabel({})).toBe("Default");
    expect(signatureLabel("color=black|size=m")).toBe("color: black / size: m");
    expect(signatureLabel("")).toBe("");
  });

  it("formats stock deltas with a sign", () => {
    expect(formatDelta(20)).toBe("+20");
    expect(formatDelta(-3)).toBe("−3");
  });

  it("has a label and a tone for every order status", () => {
    for (const s of ORDER_STATUSES) {
      expect(statusLabel(s)).not.toBe(s);
      expect(statusTone(s)).toMatch(/neutral|info|good|warning|critical/);
    }
  });
});

describe("queryString", () => {
  it("drops empty values and encodes the rest", () => {
    expect(queryString({ q: "a&b", status: undefined, email: "", page: 2, needsReview: true })).toBe("?q=a%26b&page=2&needsReview=true");
    expect(queryString({ q: undefined })).toBe("");
  });
});

describe("ApiError.fieldErrors", () => {
  it("maps VALIDATION_FAILED details by path, first message wins", () => {
    const e = new ApiError(400, "VALIDATION_FAILED", "invalid", [
      { location: "body", path: "variants.0.sku", message: "SKU: 1–64 letters" },
      { location: "body", path: "variants.0.sku", message: "second" },
      { location: "body", path: "name", message: "Required" },
    ]);
    expect(e.fieldErrors()).toEqual({ "variants.0.sku": "SKU: 1–64 letters", name: "Required" });
  });

  it("is empty for other errors", () => {
    expect(new ApiError(409, "SLUG_TAKEN", "taken", { slug: "x" }).fieldErrors()).toEqual({});
  });
});

describe("adminActions (order state machine, admin column)", () => {
  it("offers cancel for unpaid orders", () => {
    expect(adminActions({ status: "PENDING_PAYMENT", needsReview: false }).map((a) => a.status)).toEqual(["CANCELLED"]);
  });

  it("offers ship for paid orders, blocked while flagged for review", () => {
    expect(adminActions({ status: "PAID", needsReview: false })).toEqual([{ status: "FULFILLED", label: "Mark as shipped", danger: false }]);
    expect(adminActions({ status: "PAID", needsReview: true })[0]?.blockedReason).toMatch(/review/);
  });

  it("offers delivered for shipped orders", () => {
    expect(adminActions({ status: "FULFILLED", needsReview: false }).map((a) => a.status)).toEqual(["DELIVERED"]);
  });

  it.each(["CAPTURING", "DELIVERED", "CANCELLED", "EXPIRED", "REFUNDED"] as const)("offers nothing for %s", (status) => {
    expect(adminActions({ status, needsReview: false })).toEqual([]);
  });
});

describe("product form: options → variants", () => {
  it("splits option values, dropping blanks and case-insensitive repeats", () => {
    expect(splitValues(" S, M ,, L, m ")).toEqual(["S", "M", "L"]);
  });

  it("ignores options without a name or values", () => {
    expect(cleanOptions([{ name: "Size", values: "S,M" }, { name: "", values: "x" }, { name: "Color", values: " , " }])).toEqual([{ name: "Size", values: ["S", "M"] }]);
  });

  it("builds every combination, one empty combination without options", () => {
    expect(combinations([])).toEqual([{}]);
    expect(
      combinations([
        { name: "Size", values: ["S", "M"] },
        { name: "Color", values: ["Red", "Blue"] },
      ]),
    ).toEqual([
      { Size: "S", Color: "Red" },
      { Size: "S", Color: "Blue" },
      { Size: "M", Color: "Red" },
      { Size: "M", Color: "Blue" },
    ]);
  });

  it("suggests SKUs that match the API's SKU format", () => {
    expect(suggestSku("Classic Tee", { Color: "Black", Size: "M" })).toBe("CLASSIC-TEE-BLACK-M");
    expect(suggestSku("Café crème — 2x", {})).toBe("CAFE-CREME-2X");
    expect(suggestSku("", {})).toBe("SKU");
    const long = suggestSku("x".repeat(80), { Size: "XL" });
    expect(long.length).toBeLessThanOrEqual(64);
    for (const sku of [long, suggestSku("-Odd- name_", { A: "--" })]) expect(sku).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
  });

  it("keeps typed values for combinations that still exist", () => {
    const first = syncVariants("Tee", [{ name: "Size", values: ["S", "M"] }], []);
    first[0]!.price = "19.99";
    first[0]!.sku = "CUSTOM";
    const second = syncVariants("Tee", [{ name: "size", values: ["s", "M", "L"] }], first);
    expect(second).toHaveLength(3);
    expect(second[0]).toMatchObject({ price: "19.99", sku: "CUSTOM", options: { size: "s" } });
    expect(second[2]).toMatchObject({ sku: "TEE-L", price: "", stock: "0" });
  });

  it("re-suggests SKUs on rename, but keeps SKUs the admin typed", () => {
    const rows = syncVariants("", [{ name: "Size", values: ["S", "M"] }], []);
    rows[1]!.sku = "MY-SKU";
    const renamed = renameSkus("", "Wool Hat", rows);
    expect(renamed.map((r) => r.sku)).toEqual(["WOOL-HAT-S", "MY-SKU"]);
  });
});

describe("buildCreateProductBody", () => {
  const base = (): ProductDraft => ({
    name: " Wool Hat ",
    brand: " Kestrel ",
    colour: "",
    slug: "",
    description: " Warm. ",
    categoryId: "",
    isActive: true,
    images: [],
    options: [{ name: "Color", values: "Grey, Navy" }],
    variants: syncVariants("Wool Hat", [{ name: "Color", values: ["Grey", "Navy"] }], []).map((v) => ({ ...v, price: "24", stock: "5" })),
  });

  it("builds the API body in cents, without a slug when none is given", () => {
    const res = buildCreateProductBody(base());
    expect("body" in res && res.body).toEqual({
      name: "Wool Hat",
      brand: "Kestrel",
      colour: "",
      description: "Warm.",
      categoryId: null,
      isActive: true,
      images: [],
      options: [{ name: "Color", values: ["Grey", "Navy"] }],
      variants: [
        { sku: "WOOL-HAT-GREY", priceCents: 2400, compareAtPriceCents: null, initialStock: 5, options: { Color: "Grey" } },
        { sku: "WOOL-HAT-NAVY", priceCents: 2400, compareAtPriceCents: null, initialStock: 5, options: { Color: "Navy" } },
      ],
    });
  });

  it("reports errors under the API's field paths", () => {
    const d = base();
    d.name = " ";
    d.variants[0]!.price = "abc";
    d.variants[1]!.compareAt = "10";
    d.variants[1]!.stock = "-1";
    d.images = [{ url: "http://insecure.example/x.jpg", alt: "" }];
    const res = buildCreateProductBody(d);
    expect("errors" in res && res.errors).toEqual({
      name: "Enter a product name.",
      "variants.0.priceCents": "Enter a price like 19.99.",
      "variants.1.compareAtPriceCents": "Must be higher than the price.",
      "variants.1.initialStock": "Whole number, 0 or more.",
      "images.0.url": "Use an https:// URL or a path starting with /.",
    });
  });

  it("accepts a site path or https image and a lower-cased slug", () => {
    const d = { ...base(), slug: " Wool-Hat ", images: [{ url: "/images/products/hat.jpg", alt: " Grey hat " }] };
    const res = buildCreateProductBody(d);
    expect("body" in res && res.body.slug).toBe("wool-hat");
    expect("body" in res && res.body.images).toEqual([{ url: "/images/products/hat.jpg", alt: "Grey hat", optionValue: null }]);
  });

  it("sends photos grouped by colour, in the option's order, shared photos last", () => {
    const d = {
      ...base(),
      options: [{ name: "Colour", values: "Grey, Navy" }],
      variants: syncVariants("Wool Hat", [{ name: "Colour", values: ["Grey", "Navy"] }], []).map((v) => ({ ...v, price: "24" })),
      images: [
        { url: "/chart.jpg", alt: "Size chart" },
        { url: "/navy.jpg", alt: "Navy", optionValue: "Navy" },
        { url: "/grey.jpg", alt: "Grey", optionValue: "Grey" },
        { url: "/old.jpg", alt: "Old", optionValue: "Red" },
      ],
    };
    const res = buildCreateProductBody(d);
    expect("body" in res && res.body.images.map((i) => [i.url, i.optionValue])).toEqual([
      ["/grey.jpg", "Grey"],
      ["/navy.jpg", "Navy"],
      ["/chart.jpg", null],
      ["/old.jpg", null], // its colour was removed: shown for every colour
    ]);
  });
});

describe("productChanges (PATCH only what changed)", () => {
  const initial: DetailsDraft = {
    name: "Classic Tee",
    brand: "Kestrel",
    colour: "White",
    slug: "classic-tee",
    description: "Soft.",
    categoryId: "c1",
    isActive: true,
    images: [{ url: "/a.jpg", alt: "A", optionValue: null }],
  };

  it("is empty when nothing changed, including whitespace-only edits and blank image rows", () => {
    expect(productChanges(initial, { ...initial, name: " Classic Tee ", images: [...initial.images, { url: " ", alt: "" }] })).toEqual({});
  });

  it("sends changed fields only, null for a removed category", () => {
    expect(productChanges(initial, { ...initial, isActive: false, categoryId: "", slug: "Classic-Tee-2", brand: " Levis " })).toEqual({
      brand: "Levis",
      isActive: false,
      categoryId: null,
      slug: "classic-tee-2",
    });
  });

  it("sends the whole image list when one image changed", () => {
    expect(productChanges(initial, { ...initial, images: [{ url: "/a.jpg", alt: "Front" }] })).toEqual({ images: [{ url: "/a.jpg", alt: "Front", optionValue: null }] });
  });

  it("sends the image list when an image's colour changed", () => {
    expect(productChanges(initial, { ...initial, images: [{ url: "/a.jpg", alt: "A", optionValue: "Red" }] })).toEqual({
      images: [{ url: "/a.jpg", alt: "A", optionValue: "Red" }],
    });
  });
});

describe("buildAdjustment (stock form)", () => {
  it("turns a change into a delta and sends the level the admin saw", () => {
    expect(buildAdjustment({ mode: "change", amount: "+20", reason: "RESTOCK", note: " PO-1 " }, 5)).toEqual({
      body: { delta: 20, reason: "RESTOCK", note: "PO-1", expectedStockOnHand: 5 },
    });
  });

  it("turns a counted quantity into a delta", () => {
    expect(buildAdjustment({ mode: "count", amount: "7", reason: "ADJUSTMENT", note: "cycle count" }, 10)).toEqual({
      body: { delta: -3, reason: "ADJUSTMENT", note: "cycle count", expectedStockOnHand: 10 },
    });
  });

  it.each([
    [{ mode: "change", amount: "abc", reason: "RESTOCK", note: "" }, 5, /whole number/],
    [{ mode: "change", amount: "0", reason: "RESTOCK", note: "" }, 5, /cannot be 0/],
    [{ mode: "count", amount: "5", reason: "ADJUSTMENT", note: "x" }, 5, /matches/],
    [{ mode: "count", amount: "-1", reason: "ADJUSTMENT", note: "x" }, 5, /negative/],
    [{ mode: "change", amount: "-2", reason: "RESTOCK", note: "" }, 5, /restock adds stock/],
    [{ mode: "change", amount: "-2", reason: "ADJUSTMENT", note: "  " }, 5, /note/],
  ] as const)("rejects %j", (draft, onHand, message) => {
    const res = buildAdjustment(draft, onHand);
    expect("error" in res && res.error).toMatch(message);
  });
});

describe("flattenCategories", () => {
  it("orders parents by position and nests their children", () => {
    const flat = flattenCategories([
      { id: "b", slug: "b", name: "Bags", position: 2, children: [] },
      {
        id: "a",
        slug: "a",
        name: "Apparel",
        position: 1,
        children: [
          { id: "a2", slug: "a2", name: "Tops", position: 2 },
          { id: "a1", slug: "a1", name: "Hats", position: 1 },
        ],
      },
    ]);
    expect(flat.map((c) => `${"-".repeat(c.depth)}${c.label}`)).toEqual(["Apparel", "-Hats", "-Tops", "Bags"]);
  });
});

describe("draftForNewColour (Add another colour)", () => {
  it("copies details, sizes and prices; leaves colour, photos and stock to the admin", () => {
    const source = {
      id: "p1", slug: "levis-tee-white", name: "Men Round Neck Tee", brand: "Levis", colour: "White", groupId: null, colours: [],
      description: "Soft.", category: { id: "c1", slug: "tees", name: "Tees" }, isActive: true,
      images: [{ url: "/w.jpg", alt: "" }], options: [{ name: "Size", values: ["S", "M"] }], priceRange: { minCents: 4210, maxCents: 4280 },
      deletedAt: null, createdAt: "", updatedAt: "",
      variants: [
        { id: "v1", sku: "A", options: { Size: "S" }, priceCents: 4210, compareAtPriceCents: 6490, isActive: true, stockOnHand: 5, stockReserved: 0, available: 5, lowStockThreshold: 2 },
        { id: "v2", sku: "B", options: { Size: "M" }, priceCents: 4280, compareAtPriceCents: null, isActive: true, stockOnHand: 5, stockReserved: 0, available: 5, lowStockThreshold: 2 },
      ],
    };
    const d = draftForNewColour(source);
    expect(d).toMatchObject({ name: "Men Round Neck Tee", brand: "Levis", colour: "", colourOf: "p1", categoryId: "c1", images: [] });
    expect(d.variants.map((v) => [v.options.Size, v.price, v.compareAt, v.stock])).toEqual([
      ["S", "42.10", "64.90", "0"],
      ["M", "42.80", "", "0"],
    ]);
    expect(skuBase({ name: "Men Round Neck Tee", colour: "Red" })).toBe("Men Round Neck Tee Red");
    const built = buildCreateProductBody({ ...d, colour: "Red", variants: renameSkus(skuBase(d), "Men Round Neck Tee Red", d.variants) });
    expect("body" in built && built.body).toMatchObject({ colour: "Red", colourOf: "p1" });
    expect("body" in built && built.body.variants.map((v) => v.sku)).toEqual(["MEN-ROUND-NECK-TEE-RED-S", "MEN-ROUND-NECK-TEE-RED-M"]);
  });
});
