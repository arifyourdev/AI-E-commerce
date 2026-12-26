import type { CookieOptions, Request, Response } from "express";
import { getValidated } from "../../common/middleware/index.js";
import { addItemSchema, removeItemSchema, updateItemSchema } from "./cart.schemas.js";
import type { CartService } from "./cart.service.js";
import type { CartOwner, CartResult } from "./cart.types.js";

export const CART_COOKIE = "cart_token";
/** Sent to every API route: the cart, and checkout (Module 5) needs it too. */
export const CART_COOKIE_PATH = "/api/v1";
export const CART_COOKIE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export type CartControllerOptions = { cookieSecure: boolean };

/** HTTP layer: works out who owns the cart, calls the service, applies the cookie instruction. */
export class CartController {
  constructor(
    private readonly carts: CartService,
    private readonly options: CartControllerOptions,
  ) {}

  get = async (req: Request, res: Response) => {
    this.send(res, await this.carts.getCart(cartOwner(req)));
  };

  addItem = async (req: Request, res: Response) => {
    const { body } = getValidated(req, addItemSchema);
    this.send(res, await this.carts.addItem(cartOwner(req), body));
  };

  updateItem = async (req: Request, res: Response) => {
    const { params, body } = getValidated(req, updateItemSchema);
    this.send(res, await this.carts.updateItem(cartOwner(req), params.variantId, body.quantity));
  };

  removeItem = async (req: Request, res: Response) => {
    const { params } = getValidated(req, removeItemSchema);
    this.send(res, await this.carts.removeItem(cartOwner(req), params.variantId));
  };

  clear = async (req: Request, res: Response) => {
    this.send(res, await this.carts.clear(cartOwner(req)));
  };

  private send(res: Response, result: CartResult): void {
    if (result.cookie?.action === "set") {
      res.cookie(CART_COOKIE, result.cookie.token, { ...this.cookieOptions(), maxAge: CART_COOKIE_MAX_AGE_MS });
    } else if (result.cookie?.action === "clear") {
      res.clearCookie(CART_COOKIE, this.cookieOptions());
    }
    res.json({ cart: result.cart, warnings: result.warnings });
  }

  /**
   * Lax (not Strict): a shopper arriving from a link or an ad still has their
   * cart. Cross-site writes are blocked by the CSRF checks on every write route.
   */
  private cookieOptions(): CookieOptions {
    return { httpOnly: true, secure: this.options.cookieSecure, sameSite: "lax", path: CART_COOKIE_PATH };
  }
}

export function cartOwner(req: Request): CartOwner {
  const value: unknown = req.cookies?.[CART_COOKIE];
  const guestToken = typeof value === "string" && value.length > 0 ? value : undefined;
  const base = guestToken !== undefined ? { guestToken } : {};
  return req.user ? { kind: "user", userId: req.user.id, ...base } : { kind: "guest", ...base };
}
