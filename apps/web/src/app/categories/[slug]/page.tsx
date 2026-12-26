import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Breadcrumbs, JsonLd, Pagination, ProductGrid, ShopLayout } from "@/components/catalog";
import { findCategory, getCategories, getProducts } from "@/lib/catalog";
import { absoluteUrl, SITE_NAME } from "@/lib/config";
import { listingSeo, parseListing, toApiQuery } from "@/lib/listing";
import { breadcrumbJsonLd } from "@/lib/seo";

type Props = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

async function loadCategory(slug: string) {
  const found = findCategory(await getCategories(), slug);
  if (!found) notFound();
  return found;
}

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { slug } = await params;
  const { node } = await loadCategory(slug);
  const listing = parseListing(await searchParams);
  const seo = listingSeo(`/categories/${slug}`, { ...listing, q: undefined });
  return {
    title: listing.page > 1 ? `${node.name} — page ${listing.page}` : node.name,
    description: `Shop ${node.name.toLowerCase()} at ${SITE_NAME}.`,
    alternates: { canonical: seo.canonical },
    openGraph: { title: node.name, url: seo.canonical },
  };
}

export default async function CategoryPage({ params, searchParams }: Props) {
  const { slug } = await params;
  const [{ node, parents }, categories] = await Promise.all([loadCategory(slug), getCategories()]);
  // Category pages have no free-text search; a stray ?q= is ignored.
  const listing = { ...parseListing(await searchParams), q: undefined };
  const result = await getProducts(toApiQuery(listing, slug));
  const crumbs = [
    { name: "Home", path: "/" },
    ...parents.map((p) => ({ name: p.name, path: `/categories/${p.slug}` })),
    { name: node.name, path: `/categories/${node.slug}` },
  ];
  return (
    <>
      <JsonLd data={breadcrumbJsonLd(crumbs, absoluteUrl)} />
      <div className="container">
        <Breadcrumbs crumbs={crumbs} />
      </div>
      <ShopLayout
        eyebrow="Category"
        title={node.name}
        intro={`Our ${node.name.toLowerCase()} edit: considered pieces, made to be used every day.`}
        categories={categories}
        activeSlug={parents[0]?.slug ?? node.slug}
        basePath={`/categories/${slug}`}
        listing={listing}
      >
        {node.children && node.children.length > 0 && (
          <ul className="chip-row" aria-label={`${node.name} sub-categories`}>
            {node.children.map((c) => (
              <li key={c.id}>
                <Link href={`/categories/${c.slug}`} className="chip">
                  {c.name}
                </Link>
              </li>
            ))}
          </ul>
        )}
        <ProductGrid products={result.items} columns={3} priorityCount={3} />
        <Pagination basePath={`/categories/${slug}`} listing={listing} hasMore={result.hasMore} />
      </ShopLayout>
    </>
  );
}
