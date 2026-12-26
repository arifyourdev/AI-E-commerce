import Link from "next/link";
import type { ReactNode } from "react";
import { formatPriceRange } from "@/lib/format";
import { listingHref, SORT_LABELS, SORTS, type Listing } from "@/lib/listing";
import { serializeJsonLd } from "@/lib/seo";
import type { CategoryNode, ProductSummary } from "@/lib/types";
import { ArrowRightIcon } from "./icons";

/** Server components shared by the home, listing, category and product pages. */

export function JsonLd({ data }: { data: unknown }) {
  // Escaped by serializeJsonLd, so text from the catalog cannot close the <script> tag.
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(data) }} />;
}

export function SectionHeader({ eyebrow, title, link }: { eyebrow?: string; title: string; link?: { href: string; label: string } }) {
  return (
    <div className="section-header">
      <div>
        {eyebrow && <p className="eyebrow">{eyebrow}</p>}
        <h2 className="section-title">{title}</h2>
      </div>
      {link && (
        <Link href={link.href} className="text-link">
          {link.label} <ArrowRightIcon width={16} height={16} />
        </Link>
      )}
    </div>
  );
}

export function ProductCard({ product, priority = false }: { product: ProductSummary; priority?: boolean }) {
  return (
    <li className="card">
      <Link href={`/products/${product.slug}`} className="card-link">
        <div className="card-media">
          {product.image ? (
            <img src={product.image.url} alt={product.image.alt} width={800} height={1000} loading={priority ? "eager" : "lazy"} decoding="async" />
          ) : (
            <div className="image-missing" aria-hidden="true" />
          )}
          {!product.inStock && <span className="badge">Sold out</span>}
          <span className="card-cta" aria-hidden="true">
            View details <ArrowRightIcon width={14} height={14} />
          </span>
        </div>
        <div className="card-body">
          {product.brand ? <p className="card-brand">{product.brand}</p> : product.category && <p className="card-eyebrow">{product.category.name}</p>}
          <h3 className="card-title">{product.name}</h3>
          {product.colour && <p className="card-colour">{product.colour}</p>}
          <p className="card-price">{formatPriceRange(product.priceRange)}</p>
        </div>
      </Link>
    </li>
  );
}

export function ProductGrid({ products, priorityCount = 4, columns = 4 }: { products: ProductSummary[]; priorityCount?: number; columns?: 3 | 4 }) {
  if (products.length === 0) {
    return (
      <div className="empty-panel">
        <p className="empty-title">Nothing here yet</p>
        <p className="muted">No products match. Try a different search or clear the filters.</p>
      </div>
    );
  }
  return (
    <ul className={`grid grid-${columns}`}>
      {products.map((p, i) => (
        <ProductCard key={p.id} product={p} priority={i < priorityCount} />
      ))}
    </ul>
  );
}

export function Pagination({ basePath, listing, hasMore }: { basePath: string; listing: Listing; hasMore: boolean }) {
  if (listing.page === 1 && !hasMore) return null;
  return (
    <nav className="pagination" aria-label="Pagination">
      {listing.page > 1 ? (
        <Link rel="prev" className="button button-ghost" href={listingHref(basePath, listing, { page: listing.page - 1 })}>
          ← Previous
        </Link>
      ) : (
        <span />
      )}
      <span className="muted">Page {listing.page}</span>
      {hasMore ? (
        <Link rel="next" className="button button-ghost" href={listingHref(basePath, listing, { page: listing.page + 1 })}>
          Next →
        </Link>
      ) : (
        <span />
      )}
    </nav>
  );
}

/**
 * Sort and price filter as a plain GET form: it works without JavaScript, and
 * every result page has a shareable URL.
 */
function FilterForm({ basePath, listing }: { basePath: string; listing: Listing }) {
  const sorts = SORTS.filter((s) => s !== "relevance" || listing.q);
  const filtered = listing.sort !== undefined || listing.minPrice !== undefined || listing.maxPrice !== undefined;
  return (
    <form className="filters" action={basePath} method="get">
      {listing.q && <input suppressHydrationWarning type="hidden" name="q" value={listing.q} />}
      <label className="filter-field">
        <span className="filter-label">Sort by</span>
        <select suppressHydrationWarning name="sort" defaultValue={listing.sort ?? ""}>
          <option suppressHydrationWarning value="">{listing.q ? "Best match" : "Newest"}</option>
          {sorts.map((s) => (
            <option suppressHydrationWarning key={s} value={s}>
              {SORT_LABELS[s]}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="filter-field">
        <legend className="filter-label">Price</legend>
        <div className="price-inputs">
          <label>
            <span className="sr-only">Minimum price in dollars</span>
            <input suppressHydrationWarning type="number" name="min" min={0} step="0.01" inputMode="decimal" placeholder="$ Min" defaultValue={listing.minPrice !== undefined ? listing.minPrice / 100 : ""} />
          </label>
          <span aria-hidden="true">–</span>
          <label>
            <span className="sr-only">Maximum price in dollars</span>
            <input suppressHydrationWarning type="number" name="max" min={0} step="0.01" inputMode="decimal" placeholder="$ Max" defaultValue={listing.maxPrice !== undefined ? listing.maxPrice / 100 : ""} />
          </label>
        </div>
      </fieldset>
      <button suppressHydrationWarning type="submit" className="button button-primary button-block">
        Apply
      </button>
      {filtered && (
        <Link href={listing.q ? listingHref(basePath, { page: 1, q: listing.q }) : basePath} className="text-link small">
          Clear filters
        </Link>
      )}
    </form>
  );
}

/** Shop page frame: page heading, category sidebar with filters, and the results. */
export function ShopLayout(props: {
  eyebrow: string;
  title: ReactNode;
  intro?: string;
  categories: CategoryNode[];
  activeSlug?: string;
  basePath: string;
  listing: Listing;
  children: ReactNode;
}) {
  return (
    <div className="container">
      <header className="page-hero">
        <p className="eyebrow">{props.eyebrow}</p>
        <h1 className="display">{props.title}</h1>
        {props.intro && <p className="lede">{props.intro}</p>}
      </header>
      <div className="shop">
        <aside className="shop-sidebar" aria-label="Filters">
          <nav aria-label="Shop by category" className="side-nav">
            <p className="filter-label">Categories</p>
            <ul>
              <li>
                <Link href="/products" aria-current={props.activeSlug === undefined && props.basePath === "/products" ? "page" : undefined}>
                  All products
                </Link>
              </li>
              {props.categories.map((c) => (
                <li key={c.id}>
                  <Link href={`/categories/${c.slug}`} aria-current={props.activeSlug === c.slug ? "page" : undefined}>
                    {c.name}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <FilterForm basePath={props.basePath} listing={props.listing} />
        </aside>
        <div className="shop-results">{props.children}</div>
      </div>
    </div>
  );
}

export function Breadcrumbs({ crumbs }: { crumbs: Array<{ name: string; path: string }> }) {
  return (
    <nav aria-label="Breadcrumb" className="breadcrumbs">
      <ol>
        {crumbs.map((c, i) => (
          <li key={c.path}>{i === crumbs.length - 1 ? <span aria-current="page">{c.name}</span> : <Link href={c.path}>{c.name}</Link>}</li>
        ))}
      </ol>
    </nav>
  );
}
