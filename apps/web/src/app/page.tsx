import type { Metadata } from "next";
import Link from "next/link";
import { JsonLd, ProductGrid, SectionHeader } from "@/components/catalog";
import { ArrowRightIcon, ClockIcon, PackageIcon, SparkIcon } from "@/components/icons";
import { getCategories, getProducts } from "@/lib/catalog";
import { absoluteUrl, SITE_NAME } from "@/lib/config";

export const metadata: Metadata = { alternates: { canonical: "/" } };

// Re-rendered at most once a minute (Incremental Static Regeneration).
export const revalidate = 60;

export default async function HomePage() {
  const [categories, newest] = await Promise.all([getCategories(), getProducts("sort=newest&limit=8&page=1")]);
  // One cover product per category for the category cards (each request is cached for 60 s).
  const covers = await Promise.all(categories.map((c) => getProducts(`category=${encodeURIComponent(c.slug)}&limit=1&page=1`).then((r) => r.items[0])));
  const collage = newest.items.filter((p) => p.image).slice(0, 3);

  return (
    <>
      {/* Lets search engines show a site search box for this store. */}
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "WebSite",
          name: SITE_NAME,
          url: absoluteUrl("/"),
          potentialAction: {
            "@type": "SearchAction",
            target: { "@type": "EntryPoint", urlTemplate: `${absoluteUrl("/products")}?q={search_term_string}` },
            "query-input": "required name=search_term_string",
          },
        }}
      />

      <section className="hero">
        <div className="container hero-grid">
          <div className="hero-copy">
            <p className="eyebrow">The everyday collection</p>
            <h1 className="hero-title">
              Fewer things,
              <br />
              <em>made better.</em>
            </h1>
            <p className="lede">Heavyweight cotton, stoneware made for daily use and canvas built to carry. Considered essentials from {SITE_NAME}.</p>
            <div className="hero-actions">
              <Link href="/products" className="button button-primary button-lg">
                Shop the collection <ArrowRightIcon width={18} height={18} />
              </Link>
              {categories[0] && (
                <Link href={`/categories/${categories[0].slug}`} className="button button-ghost button-lg">
                  Explore {categories[0].name}
                </Link>
              )}
            </div>
          </div>
          {collage.length > 0 && (
            <div className={`hero-collage hero-collage-${collage.length}`} aria-hidden="true">
              {collage.map((p, i) => (
                <Link key={p.id} href={`/products/${p.slug}`} tabIndex={-1} className={`collage-item collage-${i + 1}`}>
                  <img src={p.image!.url} alt="" width={800} height={1000} fetchPriority={i === 0 ? "high" : "auto"} />
                </Link>
              ))}
            </div>
          )}
        </div>
      </section>

      <section className="promise-strip" aria-label="Why shop with us">
        <div className="container promise-row">
          <p>
            <SparkIcon /> Built to last, priced fairly
          </p>
          <p>
            <ClockIcon /> Stock held for 15 minutes at checkout
          </p>
          <p>
            <PackageIcon /> Track every order, with or without an account
          </p>
        </div>
      </section>

      {categories.length > 0 && (
        <section className="container section" aria-labelledby="cat-heading">
          <div className="section-header">
            <div>
              <p className="eyebrow">Browse</p>
              <h2 id="cat-heading" className="section-title">
                Shop by category
              </h2>
            </div>
          </div>
          <ul className="category-cards">
            {categories.map((c, i) => {
              const cover = covers[i];
              return (
                <li key={c.id}>
                  <Link href={`/categories/${c.slug}`} className="category-card">
                    {cover?.image ? <img src={cover.image.url} alt="" width={800} height={1000} loading="lazy" /> : <div className="image-missing" />}
                    <span className="category-card-label">
                      <span>{c.name}</span>
                      <ArrowRightIcon width={18} height={18} />
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section className="container section" aria-label="New arrivals">
        <SectionHeader eyebrow="Just in" title="New arrivals" link={{ href: "/products", label: "View all" }} />
        <ProductGrid products={newest.items} />
      </section>

      <section className="story">
        <div className="container story-grid">
          <p className="eyebrow eyebrow-light">Our approach</p>
          <blockquote className="story-quote">“Buy once, use daily, keep for years. Everything we stock earns its place in your home.”</blockquote>
          <Link href="/products" className="button button-light">
            Discover the range
          </Link>
        </div>
      </section>
    </>
  );
}
