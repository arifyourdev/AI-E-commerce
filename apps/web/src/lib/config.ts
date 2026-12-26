/** Server-side settings (read at request time on the server; never sent to the browser). */
export const SITE_URL = (process.env.SITE_URL ?? "http://localhost:3000").replace(/\/+$/, "");
export const API_INTERNAL_URL = (process.env.API_INTERNAL_URL ?? "http://localhost:4000").replace(/\/+$/, "");

export const SITE_NAME = "Young Bee";
export const SITE_DESCRIPTION = "Everyday apparel, kitchenware and bags, made to last.";

/** How long server-rendered catalog data may be reused before it is fetched again (seconds). */
export const CATALOG_REVALIDATE_SECONDS = 60;

/** Turns a site-relative path ("/products/mug") into an absolute URL for canonical links and structured data. */
export function absoluteUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  return `${SITE_URL}${path.startsWith("/") ? "" : "/"}${path}`;
}
