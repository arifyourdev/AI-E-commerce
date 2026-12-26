import cookieParser from "cookie-parser";
import { Router } from "express";
import { createRateLimiter, requireSameOrigin, validate, type RateLimiterDeps } from "../../common/middleware/index.js";
import { optionalAuthenticate, type AccessTokenService } from "../auth/index.js";
import type { CartController } from "./cart.controller.js";
import { addItemSchema, removeItemSchema, updateItemSchema } from "./cart.schemas.js";

export type CartRouterDeps = {
  controller: CartController;
  accessTokens: AccessTokenService;
  appOrigin: string;
  rateLimiterDeps: RateLimiterDeps;
  limits: { writeMax: number; writeWindowMs: number };
};

/**
 * Routes (mounted under /api/v1). Open to guests (cart_token cookie) and
 * customers (access token). Responses are personal: Cache-Control: no-store.
 *   GET    /cart
 *   POST   /cart/items                 { variantId, quantity }
 *   PATCH  /cart/items/:variantId      { quantity }
 *   DELETE /cart/items/:variantId
 *   DELETE /cart
 * Writes need X-Requested-With and a same-origin Origin (the cookie makes them CSRF targets).
 */
export function createCartRouter(deps: CartRouterDeps): Router {
  const router = Router();
  // Fail open: a Redis outage should not stop people shopping; checkout has its own fail-closed limit.
  const writeLimiter = createRateLimiter(
    { name: "cart-write", windowMs: deps.limits.writeWindowMs, limit: deps.limits.writeMax, failClosed: false },
    deps.rateLimiterDeps,
  );
  const guardWrite = [requireSameOrigin([deps.appOrigin]), writeLimiter];

  router.use("/cart", cookieParser(), optionalAuthenticate(deps.accessTokens), (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  const { controller } = deps;
  router.get("/cart", controller.get);
  router.post("/cart/items", ...guardWrite, validate(addItemSchema), controller.addItem);
  router.patch("/cart/items/:variantId", ...guardWrite, validate(updateItemSchema), controller.updateItem);
  router.delete("/cart/items/:variantId", ...guardWrite, validate(removeItemSchema), controller.removeItem);
  router.delete("/cart", ...guardWrite, controller.clear);
  return router;
}
