import type { Metadata } from "next";
import { Breadcrumbs, JsonLd, ProductGrid, SectionHeader } from "@/components/catalog";
import { ProductView } from "@/components/product-view";
import { getProductOr404, getProducts } from "@/lib/catalog";
import { absoluteUrl, SITE_NAME } from "@/lib/config";
import { formatPriceRange } from "@/lib/format";
import { breadcrumbJsonLd, metaDescription, productJsonLd } from "@/lib/seo";

type Props = { params: Promise<{ slug: string }> };

// Rendered on the first request for each product, then served from cache and
// refreshed in the background at most once a minute.
export const revalidate = 60;

/**
 * No products are rendered at build time (so a build never depends on the
 * catalog); returning an empty list turns on ISR for every product URL
 * instead of rendering it on each request.
 */
export async function generateStaticParams(): Promise<Array<{ slug: string }>> {
  return [];
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const product = await getProductOr404((await params).slug);
  const description = metaDescription(product.description, `${product.name} — ${formatPriceRange(product.priceRange)} at ${SITE_NAME}.`);
  const path = `/products/${product.slug}`;
  return {
    title: [product.brand, product.name].filter(Boolean).join(" ") + (product.colour ? ` – ${product.colour}` : ""),
    description,
    alternates: { canonical: path },
    openGraph: {
      type: "website",
      title: product.name,
      description,
      url: path,
      images: product.images.map((i) => ({ url: i.url, alt: i.alt })),
    },
  };
}

export default async function ProductPage({ params }: Props) {
  // The same request as generateMetadata: Next de-duplicates it, so the API is called once.
  const product = await getProductOr404((await params).slug);
  const related = product.category
    ? (await getProducts(`category=${encodeURIComponent(product.category.slug)}&limit=5&page=1`)).items.filter((p) => p.id !== product.id).slice(0, 4)
    : [];
  const crumbs = [
    { name: "Home", path: "/" },
    ...(product.category ? [{ name: product.category.name, path: `/categories/${product.category.slug}` }] : []),
    { name: product.name, path: `/products/${product.slug}` },
  ];
  const paragraphs = product.description?.split(/\n{2,}/) ?? [];

  return (
    <div className="container">
      <JsonLd data={productJsonLd(product, absoluteUrl)} />
      <JsonLd data={breadcrumbJsonLd(crumbs, absoluteUrl)} />
      <Breadcrumbs crumbs={crumbs} />
      <ProductView product={product}>
          <div className="accordion">
            {paragraphs.length > 0 && (
              <details open>
                <summary>Product details</summary>
                {paragraphs.map((para, i) => (
                  <p key={i}>{para}</p>
                ))}
              </details>
            )}
            <details>
              <summary>Shipping</summary>
              <p>Shipping and tax are calculated when you place your order and shown before payment. Your items are held for you for 15 minutes after checkout.</p>
            </details>
            <details>
              <summary>Orders &amp; cancellations</summary>
              <p>You can cancel an order at any time before it is paid. Track any order from the footer with your order number and email, no account needed.</p>
            </details>
          </div>
      </ProductView>

      {related.length > 0 && (
        <section className="section" aria-label="You may also like">
          <SectionHeader eyebrow="Pairs well with" title="You may also like" link={product.category ? { href: `/categories/${product.category.slug}`, label: `More ${product.category.name.toLowerCase()}` } : undefined} />
          <ProductGrid products={related} priorityCount={0} />
        </section>
      )}
    </div>
  );
}
