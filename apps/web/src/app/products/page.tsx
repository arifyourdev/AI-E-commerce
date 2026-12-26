import type { Metadata } from "next";
import { Breadcrumbs, Pagination, ProductGrid, ShopLayout } from "@/components/catalog";
import { getCategories, getProducts } from "@/lib/catalog";
import { listingSeo, parseListing, toApiQuery } from "@/lib/listing";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const listing = parseListing(await searchParams);
  const seo = listingSeo("/products", listing);
  const title = listing.q ? `Search results for “${listing.q}”` : listing.page > 1 ? `All products — page ${listing.page}` : "All products";
  return {
    title,
    description: "Browse every product in the store: apparel, kitchenware and bags.",
    alternates: { canonical: seo.canonical },
    robots: { index: seo.index, follow: true },
  };
}

export default async function ProductsPage({ searchParams }: Props) {
  const listing = parseListing(await searchParams);
  const [result, categories] = await Promise.all([getProducts(toApiQuery(listing)), getCategories()]);
  return (
    <>
      <div className="container">
        <Breadcrumbs crumbs={[{ name: "Home", path: "/" }, { name: "All products", path: "/products" }]} />
      </div>
      <ShopLayout
        eyebrow={listing.q ? "Search" : "The collection"}
        title={listing.q ? <>Results for “{listing.q}”</> : "All products"}
        intro={listing.q ? undefined : "Every piece in the store, from wardrobe staples to things for the kitchen."}
        categories={categories}
        basePath="/products"
        listing={listing}
      >
        <ProductGrid products={result.items} columns={3} priorityCount={3} />
        <Pagination basePath="/products" listing={listing} hasMore={result.hasMore} />
      </ShopLayout>
    </>
  );
}
