import { createHash } from "node:crypto";
import cookieParser from "cookie-parser";
import { Router, type Request, type RequestHandler } from "express";
import { createRateLimiter, requireSameOrigin, validate, type RateLimiterDeps } from "../../common/middleware/index.js";
import type { AccessTokenService } from "./access-token.js";
import type { AuthController } from "./auth.controller.js";
import { authenticate } from "./auth.middleware.js";
import { loginSchema, registerSchema } from "./auth.schemas.js";

export type AuthRateLimits = {
  loginIpMax: number;
  loginEmailMax: number;
  loginWindowMs: number;
  registerMax: number;
  registerWindowMs: number;
};

export type AuthRouterDeps = {
  controller: AuthController;
  accessTokens: AccessTokenService;
  appOrigin: string;
  /** Development only (ADMIN_DEV_ORIGINS): further origins accepted by the cookie routes. */
  extraOrigins?: readonly string[];
  limits: AuthRateLimits;
  rateLimiterDeps: RateLimiterDeps;
};

/**
 * Key for the per-email login limit: a hash of the normalised email, so raw
 * email addresses are never stored in Redis. The limit applies equally to
 * registered and unknown emails, so it reveals nothing about which exist.
 */
function emailKey(req: Request): string {
  const email: unknown = (req.body as { email?: unknown } | undefined)?.email;
  const normalised = typeof email === "string" ? email.trim().toLowerCase() : "";
  return createHash("sha256").update(normalised).digest("hex");
}

/**
 * Routes (mounted under /api/v1):
 *   POST /auth/register     rate limited per IP
 *   POST /auth/login        rate limited per IP and per email (failures)
 *   POST /auth/refresh      cookie + CSRF checks
 *   POST /auth/logout       cookie + CSRF checks
 *   POST /auth/logout-all   access token
 *   GET  /me                access token
 */
export function createAuthRouter(deps: AuthRouterDeps): Router {
  const { controller, limits, rateLimiterDeps } = deps;
  const router = Router();

  // Login, registration and session endpoints fail CLOSED when Redis is down:
  // unlimited password guessing costs more than a short outage.
  const registerLimiter = createRateLimiter(
    { name: "register-ip", windowMs: limits.registerWindowMs, limit: limits.registerMax, failClosed: true },
    rateLimiterDeps,
  );
  const loginIpLimiter = createRateLimiter(
    { name: "login-ip", windowMs: limits.loginWindowMs, limit: limits.loginIpMax, failClosed: true },
    rateLimiterDeps,
  );
  const loginEmailLimiter = createRateLimiter(
    {
      name: "login-email",
      windowMs: limits.loginWindowMs,
      limit: limits.loginEmailMax,
      failClosed: true,
      countOnlyFailures: true,
      key: emailKey,
    },
    rateLimiterDeps,
  );
  const sessionLimiter = createRateLimiter(
    { name: "session-ip", windowMs: limits.loginWindowMs, limit: limits.loginIpMax * 5, failClosed: true },
    rateLimiterDeps,
  );
  const csrf = requireSameOrigin([deps.appOrigin, ...(deps.extraOrigins ?? [])]);
  const cookies: RequestHandler = cookieParser();
  const requireAuth = authenticate(deps.accessTokens);

  router.post("/auth/register", registerLimiter, validate(registerSchema), controller.register);
  router.post("/auth/login", loginIpLimiter, loginEmailLimiter, validate(loginSchema), controller.login);
  router.post("/auth/refresh", sessionLimiter, csrf, cookies, controller.refresh);
  router.post("/auth/logout", sessionLimiter, csrf, cookies, controller.logout);
  router.post("/auth/logout-all", requireAuth, controller.logoutAll);
  router.get("/me", requireAuth, controller.me);

  return router;
}
