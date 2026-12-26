import cookieParser from "cookie-parser";
import { Router, type Request } from "express";
import { ipKeyGenerator } from "express-rate-limit";
import { createRateLimiter, requireSameOrigin, validate, type RateLimiterDeps } from "../../common/middleware/index.js";
import { authenticate, optionalAuthenticate, requireRole, type AccessTokenService } from "../auth/index.js";
import { CART_COOKIE, guestCartHash } from "../cart/index.js";
import type { OrderAdminController, OrderController } from "./orders.controller.js";
import {
  adminListOrdersSchema,
  adminUpdateStatusSchema,
  checkoutSchema,
  listMyOrdersSchema,
  lookupSchema,
  orderNumberParams,
} from "./orders.schemas.js";

export type OrderRateLimits = {
  checkoutMax: number;
  checkoutIpMax: number;
  checkoutWindowMs: number;
  lookupMax: number;
  lookupWindowMs: number;
};

export type OrderRouterDeps = {
  controller: OrderController;
  accessTokens: AccessTokenService;
  appOrigin: string;
  rateLimiterDeps: RateLimiterDeps;
  limits: OrderRateLimits;
};

/** Checkout limit key: the customer, else the guest cart, else the IP. */
function buyerKey(req: Request): string {
  if (req.user) return `u:${req.user.id}`;
  const cookie: unknown = req.cookies?.[CART_COOKIE];
  const hash = guestCartHash(typeof cookie === "string" ? cookie : undefined);
  // ipKeyGenerator groups IPv6 addresses by subnet so a client cannot dodge the limit by rotating addresses.
  return hash ? `g:${hash}` : `ip:${ipKeyGenerator(req.ip ?? "unknown")}`;
}

/**
 * Routes (mounted under /api/v1). Responses: Cache-Control: no-store.
 *   POST /checkout                      Idempotency-Key required; guest or customer
 *   GET  /orders                        customer: own orders
 *   POST /orders/lookup                 { orderNumber, email } → status only (guests)
 *   GET  /orders/:orderNumber           owner (token) or guest (order_access cookie)
 *   POST /orders/:orderNumber/cancel    same; only while PENDING_PAYMENT
 * Cookie-authenticated writes need X-Requested-With and a same-origin Origin (CSRF).
 */
export function createOrderRouter(deps: OrderRouterDeps): Router {
  const { controller, limits, rateLimiterDeps } = deps;
  const router = Router();

  // Fail CLOSED: checkout reserves stock, so an unlimited client could lock up inventory.
  const checkoutBuyerLimiter = createRateLimiter(
    { name: "checkout-buyer", windowMs: limits.checkoutWindowMs, limit: limits.checkoutMax, failClosed: true, key: buyerKey },
    rateLimiterDeps,
  );
  const checkoutIpLimiter = createRateLimiter(
    { name: "checkout-ip", windowMs: limits.checkoutWindowMs, limit: limits.checkoutIpMax, failClosed: true },
    rateLimiterDeps,
  );
  // Fail CLOSED: lookup answers "is there an order with this number and email?".
  const lookupLimiter = createRateLimiter(
    { name: "order-lookup", windowMs: limits.lookupWindowMs, limit: limits.lookupMax, failClosed: true },
    rateLimiterDeps,
  );
  const csrf = requireSameOrigin([deps.appOrigin]);

  router.use(["/checkout", "/orders"], cookieParser(), optionalAuthenticate(deps.accessTokens), (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  router.post("/checkout", csrf, checkoutIpLimiter, checkoutBuyerLimiter, validate(checkoutSchema), controller.checkout);
  router.get("/orders", validate(listMyOrdersSchema), controller.listMine);
  router.post("/orders/lookup", lookupLimiter, validate(lookupSchema), controller.lookup);
  router.get("/orders/:orderNumber", validate(orderNumberParams), controller.get);
  router.post("/orders/:orderNumber/cancel", csrf, validate(orderNumberParams), controller.cancel);
  return router;
}

/**
 * Admin routes (mounted under /api/v1/admin/orders). ADMIN only.
 *   GET  /                       ?status&needsReview&email&page&limit
 *   GET  /:orderNumber
 *   POST /:orderNumber/status    { status: FULFILLED | DELIVERED | CANCELLED, note? }
 */
export function createOrderAdminRouter(controller: OrderAdminController, accessTokens: AccessTokenService): Router {
  const router = Router();
  router.use(authenticate(accessTokens), requireRole("ADMIN"), (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  router.get("/", validate(adminListOrdersSchema), controller.list);
  router.get("/:orderNumber", validate(orderNumberParams), controller.get);
  router.post("/:orderNumber/status", validate(adminUpdateStatusSchema), controller.updateStatus);
  return router;
}
