import type { PublicUser, Role } from "../users/index.js";

/** The authenticated caller, taken from a verified access token. */
export type AuthUser = {
  id: string;
  role: Role;
};

declare module "express-serve-static-core" {
  interface Request {
    /** Set by the `authenticate` middleware. */
    user?: AuthUser;
  }
}

/** Where a login came from; stored with the refresh token for the user's session list. */
export type ClientContext = {
  ip: string | undefined;
  userAgent: string | undefined;
};

/** Everything a successful login, registration or refresh produces. */
export type AuthSession = {
  user: PublicUser;
  accessToken: string;
  /** Access token lifetime in seconds. */
  expiresIn: number;
  /** The raw refresh token: goes ONLY into the httpOnly cookie, never into a response body. */
  refreshToken: string;
  refreshTokenExpiresAt: Date;
};
