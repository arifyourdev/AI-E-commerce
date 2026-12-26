import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Page not found", robots: { index: false, follow: true } };

/** Rendered with HTTP 404, so search engines drop removed products instead of indexing an error page. */
export default function NotFound() {
  return (
    <section className="container empty-state">
      <h1>Page not found</h1>
      <p>This page or product does not exist, or is no longer for sale.</p>
      <Link href="/products" className="button button-primary">
        Browse all products
      </Link>
    </section>
  );
}
