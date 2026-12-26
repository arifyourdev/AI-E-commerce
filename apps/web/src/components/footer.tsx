import Link from "next/link";
import { getCategories } from "@/lib/catalog";
import { SITE_DESCRIPTION, SITE_NAME } from "@/lib/config";
import { LockIcon, PackageIcon, ShieldIcon } from "./icons";

export async function Footer() {
  let categories: Awaited<ReturnType<typeof getCategories>> = [];
  try {
    categories = await getCategories();
  } catch {
    // Footer links are optional; never fail the page for them.
  }
  return (
    <footer className="site-footer">
      <div className="container">
        <ul className="footer-promises">
          <li>
            <LockIcon />
            <span>
              <strong>Secure checkout</strong>
              Encrypted from cart to confirmation
            </span>
          </li>
          <li>
            <PackageIcon />
            <span>
              <strong>Track any order</strong>
              No account needed, just your email
            </span>
          </li>
          <li>
            <ShieldIcon />
            <span>
              <strong>Stock held for you</strong>
              Reserved the moment you check out
            </span>
          </li>
        </ul>
        <div className="footer-grid">
          <div className="footer-brand">
            <Link href="/" className="logo">
              <span className="logo-mark" aria-hidden="true">
                YB
              </span>
              <span className="logo-word">{SITE_NAME}</span>
            </Link>
            <p>{SITE_DESCRIPTION}</p>
          </div>
          <nav aria-label="Shop">
            <h2>Shop</h2>
            <ul>
              <li>
                <Link href="/products">All products</Link>
              </li>
              {categories.map((c) => (
                <li key={c.id}>
                  <Link href={`/categories/${c.slug}`}>{c.name}</Link>
                </li>
              ))}
            </ul>
          </nav>
          <nav aria-label="Help">
            <h2>Help</h2>
            <ul>
              <li>
                <Link href="/orders/lookup">Track an order</Link>
              </li>
              <li>
                <Link href="/account">Your account</Link>
              </li>
              <li>
                <Link href="/cart">Your bag</Link>
              </li>
            </ul>
          </nav>
        </div>
        <p className="footer-legal">
          © {new Date().getFullYear()} {SITE_NAME}. All rights reserved.
        </p>
      </div>
    </footer>
  );
}
