import type { Request, Response } from "express";
import { getValidated } from "../../common/middleware/index.js";
import { currentUser } from "../auth/index.js";
import type { CatalogAdminService } from "./catalog-admin.service.js";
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
import type { CatalogService } from "./catalog.service.js";

/**
 * Browsers and the CDN/nginx may keep public catalog responses briefly.
 * Product detail carries live stock flags, so it gets a shorter lifetime.
 */
const PUBLIC_LIST_CACHE = "public, max-age=60";
const PUBLIC_DETAIL_CACHE = "public, max-age=15";

export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  listCategories = async (_req: Request, res: Response) => {
    res.set("Cache-Control", PUBLIC_LIST_CACHE).json({ categories: await this.catalog.listCategories() });
  };

  listProducts = async (req: Request, res: Response) => {
    const { query } = getValidated(req, listProductsSchema);
    res.set("Cache-Control", PUBLIC_LIST_CACHE).json(await this.catalog.listProducts(query));
  };

  getProduct = async (req: Request, res: Response) => {
    const { params } = getValidated(req, productSlugSchema);
    res.set("Cache-Control", PUBLIC_DETAIL_CACHE).json({ product: await this.catalog.getProduct(params.slug) });
  };
}

/** Admin endpoints. Responses are never cached (Cache-Control: no-store is set by the router). */
export class CatalogAdminController {
  constructor(private readonly admin: CatalogAdminService) {}

  createCategory = async (req: Request, res: Response) => {
    const { body } = getValidated(req, createCategorySchema);
    res.status(201).json({ category: await this.admin.createCategory(body) });
  };

  updateCategory = async (req: Request, res: Response) => {
    const { params, body } = getValidated(req, updateCategorySchema);
    res.json({ category: await this.admin.updateCategory(params.id, body) });
  };

  deleteCategory = async (req: Request, res: Response) => {
    const { params } = getValidated(req, idParamsSchema);
    await this.admin.deleteCategory(params.id);
    res.status(204).end();
  };

  listProducts = async (req: Request, res: Response) => {
    const { query } = getValidated(req, adminListProductsSchema);
    res.json(await this.admin.listProducts(query));
  };

  getProduct = async (req: Request, res: Response) => {
    const { params } = getValidated(req, idParamsSchema);
    res.json({ product: await this.admin.getProduct(params.id) });
  };

  createProduct = async (req: Request, res: Response) => {
    const { body } = getValidated(req, createProductSchema);
    const product = await this.admin.createProduct(body, currentUser(req).id);
    res.status(201).location(`/api/v1/admin/products/${product.id}`).json({ product });
  };

  /** 200 with one result per product; check each result's `ok`. */
  bulkCreateProducts = async (req: Request, res: Response) => {
    const { body } = getValidated(req, bulkCreateProductsSchema);
    const results = await this.admin.bulkCreateProducts(body.products, currentUser(req).id);
    res.json({ created: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results });
  };

  updateProduct = async (req: Request, res: Response) => {
    const { params, body } = getValidated(req, updateProductSchema);
    res.json({ product: await this.admin.updateProduct(params.id, body) });
  };

  deleteProduct = async (req: Request, res: Response) => {
    const { params } = getValidated(req, idParamsSchema);
    await this.admin.deleteProduct(params.id, currentUser(req).id);
    res.status(204).end();
  };

  addVariant = async (req: Request, res: Response) => {
    const { params, body } = getValidated(req, createVariantSchema);
    res.status(201).json({ product: await this.admin.addVariant(params.id, body, currentUser(req).id) });
  };

  updateVariant = async (req: Request, res: Response) => {
    const { params, body } = getValidated(req, updateVariantSchema);
    res.json({ product: await this.admin.updateVariant(params.id, body) });
  };
}
