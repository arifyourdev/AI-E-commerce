import type { Request, Response } from "express";
import { getValidated } from "../../common/middleware/index.js";
import { currentUser } from "../auth/index.js";
import { changeRoleSchema, listUsersSchema, topProductsSchema } from "./admin.schemas.js";
import type { DashboardService } from "./dashboard.service.js";
import type { UsersAdminService } from "./users-admin.service.js";

/** Admin dashboard and user management. Cache-Control: no-store is set by the router. */
export class AdminController {
  constructor(
    private readonly dashboard: DashboardService,
    private readonly users: UsersAdminService,
  ) {}

  kpis = async (_req: Request, res: Response) => {
    res.json({ kpis: await this.dashboard.kpis() });
  };

  topProducts = async (req: Request, res: Response) => {
    const { query } = getValidated(req, topProductsSchema);
    res.json(await this.dashboard.topProducts(query.days, query.limit));
  };

  listUsers = async (req: Request, res: Response) => {
    const { query } = getValidated(req, listUsersSchema);
    res.json(await this.users.list(query));
  };

  changeRole = async (req: Request, res: Response) => {
    const { params, body } = getValidated(req, changeRoleSchema);
    res.json({ user: await this.users.changeRole(params.id, body.role, { id: currentUser(req).id, ip: req.ip }) });
  };
}
