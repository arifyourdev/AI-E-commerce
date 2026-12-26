import type { CookieOptions, Request, Response } from "express";
import { getValidated } from "../../common/middleware/index.js";
import { RefreshTokenError } from "./auth.errors.js";
import { currentUser } from "./auth.middleware.js";
import { loginSchema, registerSchema } from "./auth.schemas.js";
import type { AuthService } from "./auth.service.js";
import type { AuthSession, ClientContext } from "./auth.types.js";

export const REFRESH_COOKIE = "rt";
/** The cookie is only ever sent to the auth endpoints that need it. */
export const REFRESH_COOKIE_PATH = "/api/v1/auth";

export type AuthControllerOptions = { cookieSecure: boolean };

/** HTTP layer only: reads the request, calls the service, shapes the response. */
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly options: AuthControllerOptions,
  ) {}

  register = async (req: Request, res: Response) => {
    const { body } = getValidated(req, registerSchema);
    const session = await this.auth.register(body, clientContext(req));
    this.sendSession(res.status(201), session);
  };

  login = async (req: Request, res: Response) => {
    const { body } = getValidated(req, loginSchema);
    const session = await this.auth.login(body, clientContext(req));
    this.sendSession(res.status(200), session);
  };

  refresh = async (req: Request, res: Response) => {
    try {
      const session = await this.auth.refresh(readRefreshCookie(req), clientContext(req));
      this.sendSession(res.status(200), session);
    } catch (err) {
      // A dead session cookie is useless to the browser: remove it, except
      // when another tab just rotated it (the cookie jar already has the new one).
      if (!(err instanceof RefreshTokenError && err.reason === "REFRESH_TOKEN_ROTATED")) {
        this.clearCookie(res);
      }
      throw err;
    }
  };

  logout = async (req: Request, res: Response) => {
    await this.auth.logout(readRefreshCookie(req));
    this.clearCookie(res);
    res.status(204).end();
  };

  logoutAll = async (req: Request, res: Response) => {
    const revoked = await this.auth.logoutAll(currentUser(req).id);
    this.clearCookie(res);
    res.status(200).json({ revokedSessions: revoked });
  };

  me = async (req: Request, res: Response) => {
    res.json({ user: await this.auth.getProfile(currentUser(req).id) });
  };

  private sendSession(res: Response, session: AuthSession): void {
    res.cookie(REFRESH_COOKIE, session.refreshToken, {
      ...this.cookieOptions(),
      expires: session.refreshTokenExpiresAt,
    });
    // The refresh token is deliberately NOT in the body: page scripts can
    // never read it, so XSS cannot steal a long-lived credential.
    res.json({ user: session.user, accessToken: session.accessToken, tokenType: "Bearer", expiresIn: session.expiresIn });
  }

  private clearCookie(res: Response): void {
    res.clearCookie(REFRESH_COOKIE, this.cookieOptions());
  }

  private cookieOptions(): CookieOptions {
    return { httpOnly: true, secure: this.options.cookieSecure, sameSite: "strict", path: REFRESH_COOKIE_PATH };
  }
}

function readRefreshCookie(req: Request): string | undefined {
  const value: unknown = req.cookies?.[REFRESH_COOKIE];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function clientContext(req: Request): ClientContext {
  return { ip: req.ip, userAgent: req.get("user-agent") };
}
