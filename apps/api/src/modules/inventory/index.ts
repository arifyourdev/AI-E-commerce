// Public interface of the inventory module.
export {
  InventoryAdminService,
  type AdjustmentResult,
  type InventoryAdminDeps,
  type StockChangeListener,
} from "./inventory-admin.service.js";
export { InventoryAdminController } from "./inventory.controller.js";
export {
  InsufficientStockError,
  InventoryInvariantError,
  StockBelowReservedError,
  StockChangedError,
  StockLimitError,
  type StockShortage,
} from "./inventory.errors.js";
export { PrismaInventoryRepository, type InventoryRepository } from "./inventory.repository.js";
export { createInventoryAdminRouter } from "./inventory.routes.js";
export { InventoryService, normalizeLines, type InventoryDeps } from "./inventory.service.js";
export type * from "./inventory.types.js";
