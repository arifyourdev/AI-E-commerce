import { z } from "zod";

/**
 * Environment configuration, validated once at startup.
 * The process refuses to start if anything is missing or invalid, so a
 * misconfiguration fails at deploy time instead of on the first request.
 */
const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  /** Number of reverse-proxy hops to trust for X-Forwarded-For (1 behind nginx). */
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),

  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),

  RATE_LIMIT_GLOBAL_MAX: z.coerce.number().int().positive().default(300),
  RATE_LIMIT_GLOBAL_WINDOW_MS: z.coerce.number().int().positive().default(15 * 60 * 1000),

  /** Time allowed for in-flight requests to finish on shutdown. */
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),

  // --- Authentication (module 1) ---------------------------------------------
  /** Public origin of the shop, e.g. https://shop.example.com. Used by the CSRF origin check. */
  APP_ORIGIN: z.url(),
  /**
   * Development only: extra origins the sign-in, refresh and logout routes accept,
   * comma-separated, e.g. http://localhost:5173 for the admin app's Vite dev server.
   * In production the admin app is served from APP_ORIGIN (under /admin), so this
   * stays empty; it is refused when NODE_ENV=production.
   */
  ADMIN_DEV_ORIGINS: z
    .string()
    .default("")
    .transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean))
    .pipe(z.array(z.url({ protocol: /^https?$/ }))),
  /** RS256 key pair, PEM, base64-encoded so it fits on one line. Generate: npm run keys:generate */
  JWT_PRIVATE_KEY_BASE64: z.string().min(1, "missing; run `npm run keys:generate` in apps/api"),
  JWT_PUBLIC_KEY_BASE64: z.string().min(1, "missing; run `npm run keys:generate` in apps/api"),
  JWT_ISSUER: z.string().min(1).default("shop-api"),
  JWT_AUDIENCE: z.string().min(1).default("shop"),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  /** Secure flag on the refresh cookie. Only set false for plain-http local setups that are not "localhost". */
  COOKIE_SECURE: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  BCRYPT_COST: z.coerce.number().int().min(10).max(15).default(12),

  /** Login: per client IP, all outcomes. */
  RATE_LIMIT_LOGIN_IP_MAX: z.coerce.number().int().positive().default(20),
  /** Login: per email address, failed attempts only. */
  RATE_LIMIT_LOGIN_EMAIL_MAX: z.coerce.number().int().positive().default(5),
  RATE_LIMIT_LOGIN_WINDOW_MS: z.coerce.number().int().positive().default(15 * 60 * 1000),
  /** Registration: per client IP. */
  RATE_LIMIT_REGISTER_MAX: z.coerce.number().int().positive().default(10),
  RATE_LIMIT_REGISTER_WINDOW_MS: z.coerce.number().int().positive().default(60 * 60 * 1000),
  /** Cart writes (add, update, remove, clear): per client IP. Fail open. */
  RATE_LIMIT_CART_MAX: z.coerce.number().int().positive().default(120),
  RATE_LIMIT_CART_WINDOW_MS: z.coerce.number().int().positive().default(60 * 1000),
  /** Checkout: per user or guest cart, and per client IP. Fail closed. */
  RATE_LIMIT_CHECKOUT_MAX: z.coerce.number().int().positive().default(10),
  RATE_LIMIT_CHECKOUT_IP_MAX: z.coerce.number().int().positive().default(30),
  RATE_LIMIT_CHECKOUT_WINDOW_MS: z.coerce.number().int().positive().default(60 * 1000),
  /** Guest order lookup (order number + email): per client IP. Fail closed. */
  RATE_LIMIT_ORDER_LOOKUP_MAX: z.coerce.number().int().positive().default(5),
  RATE_LIMIT_ORDER_LOOKUP_WINDOW_MS: z.coerce.number().int().positive().default(15 * 60 * 1000),

  /** Orders (assumption A13: flat shipping, flat tax rate). */
  ORDER_RESERVATION_MINUTES: z.coerce.number().int().min(5).max(60).default(15),
  SHIPPING_FLAT_CENTS: z.coerce.number().int().min(0).max(100_000).default(500),
  /** Tax in basis points of the subtotal: 825 = 8.25 %. */
  TAX_RATE_BPS: z.coerce.number().int().min(0).max(5_000).default(0),

  /** IANA time zone for "today" on the admin dashboard, e.g. America/New_York. */
  STORE_TIMEZONE: z
    .string()
    .default("UTC")
    .refine(
      (tz) => {
        try {
          new Intl.DateTimeFormat("en-US", { timeZone: tz });
          return true;
        } catch {
          return false;
        }
      },
      { error: "Must be an IANA time zone name, e.g. UTC or America/New_York." },
    ),

  // --- Uploaded product images ---------------------------------------------
  /** Folder for uploaded images, relative to the working directory (apps/api). Served at /uploads. */
  UPLOADS_DIR: z.string().min(1).default("../../uploads"),
  /** Largest accepted image, in bytes (default 5 MB). */
  UPLOAD_MAX_BYTES: z.coerce.number().int().min(10_000).max(50_000_000).default(5 * 1024 * 1024),
  /** Image uploads per client IP and window; separate from the global limit so bulk imports fit. */
  RATE_LIMIT_UPLOAD_MAX: z.coerce.number().int().positive().default(1000),
  RATE_LIMIT_UPLOAD_WINDOW_MS: z.coerce.number().int().positive().default(15 * 60 * 1000),

  /** Consecutive failed logins (across all IPs) before an account is locked. */
  LOGIN_LOCKOUT_THRESHOLD: z.coerce.number().int().min(3).default(10),
  LOGIN_LOCKOUT_MINUTES: z.coerce.number().int().min(1).default(15),
}).refine((e) => e.NODE_ENV !== "production" || e.ADMIN_DEV_ORIGINS.length === 0, {
  error: "ADMIN_DEV_ORIGINS is for development only; serve the admin app from APP_ORIGIN in production.",
  path: ["ADMIN_DEV_ORIGINS"],
});

export type Env = z.infer<typeof envSchema>;

export class ConfigError extends Error {
  override name = "ConfigError";
}

/** Parses the given variables (default: process.env). Throws ConfigError listing every problem. */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new ConfigError(`Invalid environment configuration:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
