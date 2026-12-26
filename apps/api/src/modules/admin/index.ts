// Public interface of the admin module (dashboard and user management, Module 7).
export { AdminController } from "./admin.controller.js";
export { createAdminRouter } from "./admin.routes.js";
export type * from "./admin.types.js";
export { PrismaAuditRepository, type AuditEntry, type AuditRepository } from "./audit.repository.js";
export { PrismaDashboardRepository, type DashboardRepository } from "./dashboard.repository.js";
export { DashboardService, KPI_CACHE_TTL_SECONDS, type DashboardDeps } from "./dashboard.service.js";
export { UsersAdminService, type UserPage, type UsersAdminDeps } from "./users-admin.service.js";
