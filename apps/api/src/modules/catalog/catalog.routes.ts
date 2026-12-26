import { Router } from "express";
import { validate } from "../../common/middleware/index.js";
import { authenticate, requireRole, type AccessTokenService } from "../auth/index.js";
import type { CatalogAdminController, CatalogController } from "./catalog.controller.js";
import {
  adminListProductsSchema,
  bulkCreateProductsSchema,
  createCategorySchema,
  createProductSchema,
  createVariantSchema,
  idParamsSchema,
  listProductsSchema,
  productSlugSchema,
  updateCategorySchema,
  updateProductSchema,
  updateVariantSchema,
} from "./catalog.schemas.js";

/**
 * Public routes (mounted under /api/v1):
 *   GET /categories
 *   GET /products            ?q&category&minPrice&maxPrice&sort&page&limit
 *   GET /products/:slug
 */
export function createCatalogRouter(controller: CatalogController): Router {
  const router = Router();
  router.get("/categories", controller.listCategories);
  router.get("/products", validate(listProductsSchema), controller.listProducts);
  router.get("/products/:slug", validate(productSlugSchema), controller.getProduct);
  return router;
}

/**
 * Admin routes (mounted under /api/v1/admin). Every route needs an ADMIN
 * access token; this is checked once, here, for the whole router.
 *   POST   /categories            PATCH/DELETE /categories/:id
 *   GET    /products              POST /products
 *   POST   /products/bulk         (up to 25 products; one result each)
 *   GET    /products/:id          PATCH/DELETE /products/:id
 *   POST   /products/:id/variants PATCH /variants/:id
 */
export function createCatalogAdminRouter(controller: CatalogAdminController, accessTokens: AccessTokenService): Router {
  const router = Router();
  router.use(authenticate(accessTokens), requireRole("ADMIN"), (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  router.post("/categories", validate(createCategorySchema), controller.createCategory);
  router.patch("/categories/:id", validate(updateCategorySchema), controller.updateCategory);
  router.delete("/categories/:id", validate(idParamsSchema), controller.deleteCategory);

  router.get("/products", validate(adminListProductsSchema), controller.listProducts);
  router.post("/products", validate(createProductSchema), controller.createProduct);
  router.post("/products/bulk", validate(bulkCreateProductsSchema), controller.bulkCreateProducts);
  router.get("/products/:id", validate(idParamsSchema), controller.getProduct);
  router.patch("/products/:id", validate(updateProductSchema), controller.updateProduct);
  router.delete("/products/:id", validate(idParamsSchema), controller.deleteProduct);

  router.post("/products/:id/variants", validate(createVariantSchema), controller.addVariant);
  router.patch("/variants/:id", validate(updateVariantSchema), controller.updateVariant);
  return router;
}
