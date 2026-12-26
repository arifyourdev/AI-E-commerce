import { Router } from "express";
import { validate } from "../../common/middleware/index.js";
import { authenticate, requireRole, type AccessTokenService } from "../auth/index.js";
import type { AdminController } from "./admin.controller.js";
import { changeRoleSchema, listUsersSchema, topProductsSchema } from "./admin.schemas.js";

/**
 * Admin routes (mounted under /api/v1/admin). ADMIN role only.
 *   GET   /dashboard/kpis
 *   GET   /dashboard/top-products   ?days=7|30|90&limit
 *   GET   /users                    ?q&role&page&limit
 *   PATCH /users/:id/role           { role }
 * The low-stock list is GET /admin/inventory/low-stock (Module 3).
 */
export function createAdminRouter(controller: AdminController, accessTokens: AccessTokenService): Router {
  const router = Router();
  router.use(["/dashboard", "/users"], authenticate(accessTokens), requireRole("ADMIN"), (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  router.get("/dashboard/kpis", controller.kpis);
  router.get("/dashboard/top-products", validate(topProductsSchema), controller.topProducts);
  router.get("/users", validate(listUsersSchema), controller.listUsers);
  router.patch("/users/:id/role", validate(changeRoleSchema), controller.changeRole);
  return router;
}
