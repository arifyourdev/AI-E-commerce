import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * The admin SPA is served under /admin/ on the shop's own origin in production
 * (nginx serves dist/ there), so API calls are same-origin and the refresh
 * cookie is first-party. In development Vite runs on :5173 and proxies /api to
 * the API; the API accepts this origin for sign-in only via ADMIN_DEV_ORIGINS.
 */
const API_URL = process.env.API_URL ?? "http://localhost:4000";
/** The storefront serves product images under /images; in production it shares the origin. */
const STORE_URL = process.env.STORE_URL ?? "http://localhost:3000";
/** Dev/preview port. Add its origin to ADMIN_DEV_ORIGINS in the API's .env. */
const PORT = Number(process.env.ADMIN_DEV_PORT ?? 5173);
const proxy = { "/api": { target: API_URL }, "/uploads": { target: API_URL }, "/images": { target: STORE_URL } };

/** Same policy as infra/nginx/shop.conf, so `vite preview` shows CSP problems before a deploy does. */
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' https: data:; " +
  "connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

export default defineConfig({
  base: "/admin/",
  plugins: [react()],
  server: {
    port: PORT,
    strictPort: true,
    proxy,
  },
  preview: { port: PORT, strictPort: true, proxy, headers: { "Content-Security-Policy": CSP, "X-Frame-Options": "DENY" } },
  build: { outDir: "dist", sourcemap: false },
});
