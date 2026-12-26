import type { NextConfig } from "next";

const API_INTERNAL_URL = process.env.API_INTERNAL_URL ?? "http://localhost:4000";
/** The Python chat service (Module 9). */
const CHAT_INTERNAL_URL = process.env.CHAT_INTERNAL_URL ?? "http://localhost:8000";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Development only: no Next.js badge in the corner. Real errors still open the overlay.
  devIndicators: false,
  reactStrictMode: true,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  /**
   * The browser always talks to ONE origin (docs/02 §2): the API is reached at
   * /api/v1 on the website's own host, so cookies stay first-party and no CORS
   * is needed. In production nginx routes /api/v1 straight to the API and this
   * rewrite is never hit; in development it stands in for nginx.
   */
  async rewrites() {
    return [
      // First: the chat route belongs to the chat service, not the API (nginx does the same).
      { source: "/api/v1/chat", destination: `${CHAT_INTERNAL_URL}/api/v1/chat` },
      { source: "/api/v1/:path*", destination: `${API_INTERNAL_URL}/api/v1/:path*` },
      // Uploaded product images live on the API's disk (nginx does the same).
      { source: "/uploads/:path*", destination: `${API_INTERNAL_URL}/uploads/:path*` },
    ];
  },
};

export default nextConfig;
