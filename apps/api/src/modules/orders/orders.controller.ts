import type { CookieOptions, Request, Response } from "express";
import { parseIdempotencyKey } from "../../common/idempotency/idempotency.js";
import { getValidated } from "../../common/middleware/index.js";
import { currentUser } from "../auth/index.js";
import { cartOwner } from "../cart/index.js";
import type { CheckoutService } from "./checkout.service.js";
import {
  adminListOrdersSchema,
  adminUpdateStatusSchema,
  checkoutSchema,
  listMyOrdersSchema,
  lookupSchema,
  orderNumberParams,
} from "./orders.schemas.js";
import type { OrderAdminService, OrderService } from "./orders.service.js";
import type { OrderViewer } from "./orders.types.js";

export const ORDER_ACCESS_COOKIE = "order_access";
export const ORDER_ACCESS_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** Each guest order's cookie is sent only to that order's own endpoints (detail, cancel, payments). */
export const orderAccessCookiePath = (orderNumber: string) => `/api/v1/orders/${orderNumber}`;

export type OrderControllerOptions = { cookieSecure: boolean };

export class OrderController {
  constructor(
    private readonly checkoutService: CheckoutService,
    private readonly orders: OrderService,
    private readonly options: OrderControllerOptions,
  ) {}

  checkout = async (req: Request, res: Response) => {
    const key = parseIdempotencyKey(req.get("idempotency-key"));
    const { body } = getValidated(req, checkoutSchema);
    const result = await this.checkoutService.checkout(cartOwner(req), key, body);
    if (result.guestAccessToken) {
      res.cookie(ORDER_ACCESS_COOKIE, result.guestAccessToken, {
        httpOnly: true,
        secure: this.options.cookieSecure,
        sameSite: "lax",
        path: orderAccessCookiePath(result.order.orderNumber),
        maxAge: ORDER_ACCESS_MAX_AGE_MS,
      } satisfies CookieOptions);
    }
    if (result.replayed) res.set("Idempotent-Replayed", "true");
    res.status(201).location(`/api/v1/orders/${result.order.orderNumber}`).json({ order: result.order });
  };

  listMine = async (req: Request, res: Response) => {
    const { query } = getValidated(req, listMyOrdersSchema);
    res.json(await this.orders.listMine(currentUser(req).id, query.page, query.limit));
  };

  get = async (req: Request, res: Response) => {
    const { params } = getValidated(req, orderNumberParams);
    res.json({ order: await this.orders.get(params.orderNumber, viewer(req)) });
  };

  cancel = async (req: Request, res: Response) => {
    const { params } = getValidated(req, orderNumberParams);
    res.json({ order: await this.orders.cancel(params.orderNumber, viewer(req)) });
  };

  lookup = async (req: Request, res: Response) => {
    const { body } = getValidated(req, lookupSchema);
    res.json({ order: await this.orders.lookup(body.orderNumber, body.email) });
  };
}

export class OrderAdminController {
  constructor(private readonly admin: OrderAdminService) {}

  list = async (req: Request, res: Response) => {
    const { query } = getValidated(req, adminListOrdersSchema);
    res.json(await this.admin.list(query));
  };

  get = async (req: Request, res: Response) => {
    const { params } = getValidated(req, orderNumberParams);
    res.json({ order: await this.admin.get(params.orderNumber) });
  };

  updateStatus = async (req: Request, res: Response) => {
    const { params, body } = getValidated(req, adminUpdateStatusSchema);
    res.json({ order: await this.admin.updateStatus(params.orderNumber, body.status, currentUser(req).id, body.note) });
  };
}

export function viewer(req: Request): OrderViewer {
  const cookie: unknown = req.cookies?.[ORDER_ACCESS_COOKIE];
  return {
    ...(req.user ? { userId: req.user.id } : {}),
    ...(typeof cookie === "string" && cookie.length > 0 ? { guestAccessToken: cookie } : {}),
  };
}
