import type { RequestHandler } from "express";
import { ForbiddenError } from "../errors/index.js";

export const CSRF_HEADER = "x-requested-with";

/**
 * CSRF protection for routes that authenticate with a COOKIE (refresh,
 * logout, and later the guest cart). Routes that use the Authorization
 * header are not exposed to CSRF, because browsers never add it by themselves.
 *
 * Two independent checks:
 *  1. Custom header: the request must carry `X-Requested-With`. A cross-site
 *     page cannot add a custom header without a CORS preflight, which the
 *     API never approves.
 *  2. Origin: if the browser sends an Origin header, it must be the shop's
 *     own origin. (Non-browser clients send none; they are not CSRF victims.)
 *
 * Together with SameSite cookies (architecture §12) this gives defence in depth.
 */
export function requireSameOrigin(allowedOrigins: readonly string[]): RequestHandler {
  const allowed = new Set(allowedOrigins.map((o) => new URL(o).origin));
  return (req, _res, next) => {
    if (!req.get(CSRF_HEADER)) {
      next(new ForbiddenError("Missing X-Requested-With header."));
      return;
    }
    const origin = req.get("origin");
    if (origin !== undefined && !allowed.has(origin)) {
      next(new ForbiddenError("Cross-origin request rejected."));
      return;
    }
    next();
  };
}
