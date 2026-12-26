// Public interface of the catalog module.
export { CatalogAdminService, type CatalogAdminDeps } from "./catalog-admin.service.js";
export { CATALOG_TTL_SECONDS, CatalogCache } from "./catalog.cache.js";
export { CatalogAdminController, CatalogController } from "./catalog.controller.js";
export { createCatalogAdminRouter, createCatalogRouter } from "./catalog.routes.js";
export { CatalogService } from "./catalog.service.js";
export type * from "./catalog.types.js";
export { optionSignature, slugify } from "./catalog.utils.js";
export { PrismaCategoryRepository, type CategoryRepository } from "./category.repository.js";
export { PrismaProductRepository, type ProductRepository } from "./product.repository.js";
