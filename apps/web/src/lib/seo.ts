import { centsToDecimal } from "./format";
import type { ProductDetail } from "./types";

/**
 * Serialises JSON-LD for a <script type="application/ld+json"> tag.
 * JSON.stringify alone is not safe inside HTML: a product description containing
 * "</script>" would end the tag. Escaping <, >, & and the two JS line separators
 * keeps the JSON identical for parsers while making it inert as HTML.
 */
export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/** Plain-text summary for <meta name="description">: whitespace collapsed, cut at a word boundary. */
export function metaDescription(text: string | null | undefined, fallback: string, max = 160): string {
  const clean = (text ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return fallback;
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).replace(/[\s,.;:–-]+$/, "")}…`;
}

const IN_STOCK = "https://schema.org/InStock";
const OUT_OF_STOCK = "https://schema.org/OutOfStock";

/**
 * schema.org Product for Google rich results. One variant → a single Offer
 * (with its SKU); several → an AggregateOffer with the price range.
 * `absolute` turns site paths into full URLs.
 */
export function productJsonLd(product: ProductDetail, absolute: (path: string) => string, currency = "USD") {
  const url = absolute(`/products/${product.slug}`);
  const inStock = product.variants.some((v) => v.inStock);
  const single = product.variants.length === 1 ? product.variants[0] : undefined;
  const offers = single
    ? {
        "@type": "Offer",
        url,
        sku: single.sku,
        price: centsToDecimal(single.priceCents),
        priceCurrency: currency,
        availability: single.inStock ? IN_STOCK : OUT_OF_STOCK,
      }
    : {
        "@type": "AggregateOffer",
        url,
        lowPrice: centsToDecimal(product.priceRange.minCents),
        highPrice: centsToDecimal(product.priceRange.maxCents),
        offerCount: product.variants.length,
        priceCurrency: currency,
        availability: inStock ? IN_STOCK : OUT_OF_STOCK,
      };
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.name,
    ...(product.brand ? { brand: { "@type": "Brand", name: product.brand } } : {}),
    ...(product.colour ? { color: product.colour } : {}),
    ...(product.description ? { description: product.description } : {}),
    ...(product.images.length ? { image: product.images.map((i) => absolute(i.url)) } : {}),
    ...(single ? { sku: single.sku } : {}),
    ...(product.category ? { category: product.category.name } : {}),
    url,
    offers,
  };
}

export type Crumb = { name: string; path: string };

export function breadcrumbJsonLd(crumbs: Crumb[], absolute: (path: string) => string) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: crumbs.map((c, i) => ({ "@type": "ListItem", position: i + 1, name: c.name, item: absolute(c.path) })),
  };
}
