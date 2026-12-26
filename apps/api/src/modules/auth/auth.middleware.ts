import type { Request, RequestHandler } from "express";
import { ForbiddenError, UnauthorizedError } from "../../common/errors/index.js";
import type { Role } from "../users/index.js";
import type { AccessTokenService } from "./access-token.js";
import type { AuthUser } from "./auth.types.js";

function bearerToken(req: Request): string | undefined {
  const header = req.get("authorization");
  if (!header) return undefined;
  const [scheme, token] = header.split(" ");
  return scheme?.toLowerCase() === "bearer" && token ? token : undefined;
}

/** Requires a valid access token; sets req.user. 401 otherwise. */
export function authenticate(tokens: AccessTokenService): RequestHandler {
  return async (req, _res, next) => {
    const token = bearerToken(req);
    if (!token) throw new UnauthorizedError();
    req.user = await tokens.verify(token); // throws TOKEN_EXPIRED / INVALID_TOKEN
    next();
  };
}

/**
 * For routes open to guests AND customers (cart, checkout, chat): sets
 * req.user when a valid token is sent. A token that is present but invalid
 * is still an error, so a client with an expired token learns to refresh
 * instead of silently becoming a guest.
 */
export function optionalAuthenticate(tokens: AccessTokenService): RequestHandler {
  return async (req, _res, next) => {
    const token = bearerToken(req);
    if (token) req.user = await tokens.verify(token);
    next();
  };
}

/** Role-based authorization. Use after `authenticate`. */
export function requireRole(...roles: Role[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) throw new UnauthorizedError();
    if (!roles.includes(req.user.role)) throw new ForbiddenError();
    next();
  };
}

/** For handlers behind `authenticate`: the caller, typed as present. */
export function currentUser(req: Request): AuthUser {
  if (!req.user) throw new UnauthorizedError();
  return req.user;
}
