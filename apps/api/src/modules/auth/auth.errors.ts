import { UnauthorizedError } from "../../common/errors/index.js";

/** The same error for "no such email" and "wrong password", so responses never reveal which emails exist. */
export class InvalidCredentialsError extends UnauthorizedError {
  constructor() {
    super("INVALID_CREDENTIALS", "Invalid email or password.");
  }
}

export class TokenExpiredError extends UnauthorizedError {
  constructor() {
    super("TOKEN_EXPIRED", "The access token has expired.");
  }
}

export class InvalidTokenError extends UnauthorizedError {
  constructor() {
    super("INVALID_TOKEN", "The access token is invalid.");
  }
}

export type RefreshFailure =
  | "REFRESH_TOKEN_MISSING" // no cookie
  | "REFRESH_TOKEN_INVALID" // unknown token
  | "REFRESH_TOKEN_EXPIRED"
  | "REFRESH_TOKEN_REVOKED" // logged out
  | "REFRESH_TOKEN_ROTATED" // already rotated a moment ago (another tab): retry once with the new cookie
  | "REFRESH_TOKEN_REUSED"; // old token used again: session family revoked (likely theft)

const refreshMessages: Record<RefreshFailure, string> = {
  REFRESH_TOKEN_MISSING: "Not signed in.",
  REFRESH_TOKEN_INVALID: "The session is invalid. Please sign in again.",
  REFRESH_TOKEN_EXPIRED: "The session has expired. Please sign in again.",
  REFRESH_TOKEN_REVOKED: "The session has ended. Please sign in again.",
  REFRESH_TOKEN_ROTATED: "The session was just refreshed. Please retry.",
  REFRESH_TOKEN_REUSED: "The session was ended for your security. Please sign in again.",
};

export class RefreshTokenError extends UnauthorizedError {
  constructor(readonly reason: RefreshFailure) {
    super(reason, refreshMessages[reason]);
  }
}
