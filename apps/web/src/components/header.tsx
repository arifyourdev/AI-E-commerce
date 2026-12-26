import Link from "next/link";
import { getCategories } from "@/lib/catalog";
import { SITE_NAME } from "@/lib/config";
import { CategoryMenu } from "./category-menu";
import { HeaderActions } from "./header-actions";
import { SearchIcon } from "./icons";

/** Server-rendered, sticky header: the category links are real <a> tags that crawlers follow. */
export async function Header() {
  let categories: Awaited<ReturnType<typeof getCategories>> = [];
  try {
    categories = await getCategories();
  } catch {
    // The header must not take the whole page down if the catalog is briefly unreachable.
  }
  return (
    <header className="site-header">
      <div className="container header-row">
        <Link href="/" className="logo" aria-label={`${SITE_NAME} home`}>
          <span className="logo-mark" aria-hidden="true">
            YB
          </span>
          <span className="logo-word">{SITE_NAME}</span>
        </Link>
        <CategoryMenu categories={categories} />
        <div className="header-tools">
          <form action="/products" method="get" role="search" className="header-search">
            <label className="sr-only" htmlFor="header-q">
              Search products
            </label>
            <SearchIcon className="header-search-icon" />
            <input suppressHydrationWarning id="header-q" type="search" name="q" placeholder="Search" minLength={2} maxLength={100} />
          </form>
          <HeaderActions />
        </div>
      </div>
    </header>
  );
}
