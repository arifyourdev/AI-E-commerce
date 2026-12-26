import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api-client";
import { formatPrice, formatPriceRange } from "@/lib/format";
import { listingHref, listingSeo, parseListing, safeNextPath, toApiQuery } from "@/lib/listing";
import { labelFromFile, placeholderSvg } from "@/lib/placeholder";
import { breadcrumbJsonLd, metaDescription, productJsonLd, serializeJsonLd } from "@/lib/seo";
import type { ProductDetail, ProductOption, Variant } from "@/lib/types";
import { findVariant, imagesForValue, initialSelection, percentOff, selectValue, thumbnailFor, valueState, valueStateAny, variantForValue, visualOption } from "@/lib/variants";

const abs = (p: string) => `https://shop.example.com${p}`;

describe("listing query parsing", () => {
  it("keeps valid values, converts dollars to cents and ignores the rest", () => {
    expect(parseListing({ q: "  mug ", sort: "price_asc", page: "3", min: "10", max: "25.5" })).toEqual({
      q: "mug", sort: "price_asc", page: 3, minPrice: 1000, maxPrice: 2550,
    });
    expect(parseListing({ q: "m", sort: "cheapest", page: "0", min: "-5", max: "abc" })).toEqual({ page: 1 });
    expect(parseListing({ page: "101" }).page).toBe(1); // over the API's limit
    expect(parseListing({ page: ["2", "9"] }).page).toBe(2); // repeated params: first wins
  });

  it("drops sort=relevance without a search term, and swaps a reversed price range", () => {
    expect(parseListing({ sort: "relevance" }).sort).toBeUndefined();
    expect(parseListing({ sort: "relevance", q: "tee" }).sort).toBe("relevance");
    expect(parseListing({ min: "50", max: "10" })).toMatchObject({ minPrice: 1000, maxPrice: 5000 });
  });

  it("builds the API query and page links", () => {
    const l = parseListing({ q: "tee", min: "5", page: "2" });
    expect(toApiQuery(l, "apparel")).toBe("q=tee&category=apparel&minPrice=500&page=2&limit=24");
    expect(listingHref("/products", l, { page: 3 })).toBe("/products?q=tee&min=5&page=3");
    expect(listingHref("/products", { page: 2 }, { page: 1 })).toBe("/products");
  });

  it("SEO: search results are noindex; filters and sort share the main canonical; page 2+ is self-canonical", () => {
    expect(listingSeo("/products", parseListing({ q: "mug" })).index).toBe(false);
    expect(listingSeo("/products", parseListing({ sort: "price_asc", min: "10" }))).toEqual({ canonical: "/products", index: true });
    expect(listingSeo("/categories/kitchen", parseListing({ page: "2", sort: "name" }))).toEqual({ canonical: "/categories/kitchen?page=2", index: true });
  });

  it("only allows same-site redirect targets after sign-in", () => {
    expect(safeNextPath("/checkout")).toBe("/checkout");
    expect(safeNextPath("https://evil.example")).toBe("/account");
    expect(safeNextPath("//evil.example/x")).toBe("/account");
    expect(safeNextPath("/\\evil.example")).toBe("/account");
    expect(safeNextPath(null)).toBe("/account");
  });
});

// --- variants ------------------------------------------------------------------------

const OPTIONS: ProductOption[] = [
  { name: "Size", values: ["S", "M", "L"] },
  { name: "Colour", values: ["Black", "White"] },
];
const v = (id: string, Size: string, Colour: string, inStock = true, priceCents = 1999): Variant => ({
  id, sku: id, options: { Size, Colour }, priceCents, compareAtPriceCents: null, inStock, lowStock: false,
});
// No L/White variant exists; S/Black is sold out.
const VARIANTS = [v("SB", "S", "Black", false), v("SW", "S", "White"), v("MB", "M", "Black"), v("MW", "M", "White"), v("LB", "L", "Black", true, 2199)];

describe("variant selection", () => {
  it("starts on the first in-stock variant", () => {
    expect(initialSelection(OPTIONS, VARIANTS)).toEqual({ Size: "S", Colour: "White" });
    expect(initialSelection([], [v("ONE", "", "")])).toEqual({});
  });

  it("finds the variant only when every option is chosen", () => {
    expect(findVariant(OPTIONS, VARIANTS, { Size: "L", Colour: "Black" })?.id).toBe("LB");
    expect(findVariant(OPTIONS, VARIANTS, { Size: "L" })).toBeUndefined();
    expect(findVariant(OPTIONS, VARIANTS, { Size: "L", Colour: "White" })).toBeUndefined();
    expect(findVariant([], [v("ONE", "", "")], {})?.id).toBe("ONE"); // product without options
  });

  it("marks values that are sold out or do not exist with the current choice", () => {
    expect(valueState(OPTIONS, VARIANTS, { Size: "S", Colour: "White" }, "Colour", "Black")).toBe("sold-out");
    expect(valueState(OPTIONS, VARIANTS, { Size: "L", Colour: "Black" }, "Colour", "White")).toBe("none");
    expect(valueState(OPTIONS, VARIANTS, { Size: "M", Colour: "White" }, "Size", "L")).toBe("none");
    expect(valueState(OPTIONS, VARIANTS, { Size: "M", Colour: "Black" }, "Size", "L")).toBe("available");
  });

  it("moves to an existing combination when the chosen one does not exist", () => {
    expect(selectValue(OPTIONS, VARIANTS, { Size: "M", Colour: "White" }, "Size", "L")).toEqual({ Size: "L", Colour: "Black" });
    expect(selectValue(OPTIONS, VARIANTS, { Size: "M", Colour: "White" }, "Size", "S")).toEqual({ Size: "S", Colour: "White" });
  });
});

// --- SEO -------------------------------------------------------------------------------

const PRODUCT: ProductDetail = {
  id: "p1", slug: "classic-tee", name: "Classic Tee", brand: "", colour: "", colours: [], description: "Soft </script><script>alert(1)</script> cotton & more",
  category: { id: "c1", slug: "apparel", name: "Apparel" },
  images: [{ url: "/images/products/classic-tee.jpg", alt: "Classic Tee" }],
  options: OPTIONS, priceRange: { minCents: 1999, maxCents: 2199 }, variants: VARIANTS,
};

describe("structured data", () => {
  it("cannot break out of its <script> tag, and parses back to the same data", () => {
    const json = serializeJsonLd(productJsonLd(PRODUCT, abs));
    expect(json).not.toMatch(/<|>|&/);
    expect(JSON.parse(json).description).toBe(PRODUCT.description);
    expect(serializeJsonLd({ s: "a\u2028b" })).toBe('{"s":"a\\u2028b"}');
  });

  it("several variants → AggregateOffer with the price range and absolute URLs", () => {
    const ld = productJsonLd(PRODUCT, abs);
    expect(ld).toMatchObject({
      "@type": "Product", name: "Classic Tee", url: "https://shop.example.com/products/classic-tee",
      image: ["https://shop.example.com/images/products/classic-tee.jpg"], category: "Apparel",
      offers: { "@type": "AggregateOffer", lowPrice: "19.99", highPrice: "21.99", offerCount: 5, priceCurrency: "USD", availability: "https://schema.org/InStock" },
    });
    expect(ld).not.toHaveProperty("sku");
  });

  it("one variant → a single Offer with its SKU; sold out → OutOfStock", () => {
    const one = { ...PRODUCT, options: [], description: null, images: [], variants: [{ ...v("MUG-1", "", ""), inStock: false, priceCents: 1499 }], priceRange: { minCents: 1499, maxCents: 1499 } };
    const ld = productJsonLd(one, abs);
    expect(ld).toMatchObject({ sku: "MUG-1", offers: { "@type": "Offer", sku: "MUG-1", price: "14.99", availability: "https://schema.org/OutOfStock" } });
    expect(ld).not.toHaveProperty("description");
    expect(ld).not.toHaveProperty("image");
  });

  it("breadcrumbs are numbered from 1 with absolute URLs", () => {
    expect(breadcrumbJsonLd([{ name: "Home", path: "/" }, { name: "Apparel", path: "/categories/apparel" }], abs).itemListElement).toEqual([
      { "@type": "ListItem", position: 1, name: "Home", item: "https://shop.example.com/" },
      { "@type": "ListItem", position: 2, name: "Apparel", item: "https://shop.example.com/categories/apparel" },
    ]);
  });

  it("meta descriptions collapse whitespace and cut at a word boundary", () => {
    expect(metaDescription("  Two\n\nlines  ", "fallback")).toBe("Two lines");
    expect(metaDescription(null, "fallback")).toBe("fallback");
    const long = metaDescription("word ".repeat(60), "x");
    expect(long.length).toBeLessThanOrEqual(160);
    expect(long.endsWith("word…")).toBe(true);
  });
});

describe("formatting, placeholder images and API errors", () => {
  it("formats integer cents without floating-point surprises", () => {
    expect(formatPrice(1999)).toBe("$19.99");
    expect(formatPrice(0)).toBe("$0.00");
    expect(formatPriceRange({ minCents: 1999, maxCents: 1999 })).toBe("$19.99");
    expect(formatPriceRange({ minCents: 1999, maxCents: 2199 })).toBe("$19.99 – $21.99");
  });

  it("placeholder SVG labels come from the file name and are XML-escaped", () => {
    expect(labelFromFile("classic-tee.jpg")).toBe("Classic Tee");
    expect(labelFromFile("<script>.jpg")).toBe("Product");
    expect(placeholderSvg("a&b.jpg")).not.toContain("a&b");
    expect(placeholderSvg("stoneware-mug.jpg")).toContain(">STONEWARE MUG</text>");
    expect(placeholderSvg("stoneware-mug.jpg")).toContain(`aria-label="Stoneware Mug"`);
  });

  it("turns VALIDATION_FAILED details into one message per field", () => {
    const e = new ApiError(400, "VALIDATION_FAILED", "Invalid", [
      { location: "body", path: "shippingAddress.postalCode", message: "Use letters, digits, spaces and dashes." },
      { location: "body", path: "shippingAddress.postalCode", message: "second message ignored" },
      { location: "body", path: "email", message: "Invalid email" },
    ]);
    expect(e.fieldErrors()).toEqual({ "shippingAddress.postalCode": "Use letters, digits, spaces and dashes.", email: "Invalid email" });
    expect(new ApiError(409, "EMAIL_TAKEN", "x").fieldErrors()).toEqual({});
  });
});

// --- product page: colours, photos, discount ------------------------------------------

describe("product page helpers", () => {
  const imgs = [
    { url: "/a.jpg", alt: "", optionValue: "Red" },
    { url: "/b.jpg", alt: "", optionValue: null },
    { url: "/c.jpg", alt: "", optionValue: "Black" },
  ];
  const opts: ProductOption[] = [
    { name: "Size", values: ["S", "M"] },
    { name: "Colours", values: ["Black", "Red"] },
  ];

  it("picks the option tagged on photos, else one named Colour/Color", () => {
    expect(visualOption(opts, imgs)?.name).toBe("Colours");
    expect(visualOption([{ name: "Size", values: ["S"] }, { name: "Color", values: ["Blue"] }], [])?.name).toBe("Color");
    expect(visualOption([{ name: "Size", values: ["S"] }], [])).toBeUndefined();
  });

  it("shows the chosen colour's photos first, then shared ones; all photos when nothing matches", () => {
    expect(imagesForValue(imgs, "Red").map((i) => i.url)).toEqual(["/a.jpg", "/b.jpg"]);
    expect(imagesForValue([{ url: "/x.jpg", alt: "", optionValue: "Blue" }], "Red").map((i) => i.url)).toEqual(["/x.jpg"]);
    expect(imagesForValue(imgs, undefined)).toHaveLength(3);
    expect(thumbnailFor(imgs, "Black")?.url).toBe("/c.jpg");
  });

  it("judges a colour across all sizes, so switching colour is never blocked by the current size", () => {
    // S/Black is sold out, but M/Black and L/Black are in stock.
    expect(valueState(OPTIONS, VARIANTS, { Size: "S", Colour: "White" }, "Colour", "Black")).toBe("sold-out");
    expect(valueStateAny(VARIANTS, "Colour", "Black")).toBe("available");
    expect(valueStateAny(VARIANTS, "Colour", "Green")).toBe("none");
  });

  it("works out the whole percent off", () => {
    expect(percentOff(421, 649)).toBe(35);
    expect(percentOff(1000, null)).toBeNull();
    expect(percentOff(1000, 900)).toBeNull();
  });

  it("knows the price a size button leads to", () => {
    // From S/White, "L" has no White variant: it leads to L/Black at its own price.
    const start = initialSelection(OPTIONS, VARIANTS);
    expect(start).toEqual({ Size: "S", Colour: "White" });
    expect(variantForValue(OPTIONS, VARIANTS, start, "Size", "L")).toMatchObject({ id: "LB", priceCents: 2199 });
    expect(variantForValue(OPTIONS, VARIANTS, start, "Size", "M")?.id).toBe("MW");
  });
});
