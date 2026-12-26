import type { Request, Response } from "express";
import { getValidated } from "../../common/middleware/index.js";
import { currentUser } from "../auth/index.js";
import type { InventoryAdminService } from "./inventory-admin.service.js";
import { adjustStockSchema, listMovementsSchema, lowStockSchema, variantIdSchema } from "./inventory.schemas.js";

/** Admin inventory endpoints. Cache-Control: no-store is set by the router. */
export class InventoryAdminController {
  constructor(private readonly admin: InventoryAdminService) {}

  getStock = async (req: Request, res: Response) => {
    const { params } = getValidated(req, variantIdSchema);
    res.json({ stock: await this.admin.getStock(params.id) });
  };

  adjustStock = async (req: Request, res: Response) => {
    const { params, body } = getValidated(req, adjustStockSchema);
    res.status(201).json(await this.admin.adjustStock(params.id, body, currentUser(req).id));
  };

  listMovements = async (req: Request, res: Response) => {
    const { params, query } = getValidated(req, listMovementsSchema);
    res.json(await this.admin.listMovements(params.id, query));
  };

  listLowStock = async (req: Request, res: Response) => {
    const { query } = getValidated(req, lowStockSchema);
    res.json(await this.admin.listLowStock(query));
  };
}
