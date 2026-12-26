import { Router } from "express";
import { validate } from "../../common/middleware/index.js";
import { authenticate, requireRole, type AccessTokenService } from "../auth/index.js";
import type { InventoryAdminController } from "./inventory.controller.js";
import { adjustStockSchema, listMovementsSchema, lowStockSchema, variantIdSchema } from "./inventory.schemas.js";

/**
 * Admin routes (mounted under /api/v1/admin/inventory). ADMIN role only.
 *   GET  /low-stock                      ?page&limit
 *   GET  /variants/:id                   current stock
 *   POST /variants/:id/adjustments       change on-hand stock (audited)
 *   GET  /variants/:id/movements         ?page&limit  audit history
 */
export function createInventoryAdminRouter(controller: InventoryAdminController, accessTokens: AccessTokenService): Router {
  const router = Router();
  router.use(authenticate(accessTokens), requireRole("ADMIN"), (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  router.get("/low-stock", validate(lowStockSchema), controller.listLowStock);
  router.get("/variants/:id", validate(variantIdSchema), controller.getStock);
  router.post("/variants/:id/adjustments", validate(adjustStockSchema), controller.adjustStock);
  router.get("/variants/:id/movements", validate(listMovementsSchema), controller.listMovements);
  return router;
}
