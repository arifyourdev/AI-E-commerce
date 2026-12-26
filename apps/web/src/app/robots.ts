import type { MetadataRoute } from "next";
import { absoluteUrl } from "@/lib/config";

/** Private and per-visitor pages are kept out of search results; the catalog is open. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/api/", "/cart", "/checkout", "/account", "/orders/", "/login", "/register"],
    },
    sitemap: absoluteUrl("/sitemap.xml"),
  };
}
