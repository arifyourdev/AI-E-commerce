// Public interface of the auth module.
export { AccessTokenService, JwtKeyError, loadJwtKeys, type JwtKeys } from "./access-token.js";
export { AuthController, REFRESH_COOKIE, REFRESH_COOKIE_PATH } from "./auth.controller.js";
export { InvalidCredentialsError, InvalidTokenError, RefreshTokenError, TokenExpiredError } from "./auth.errors.js";
export { authenticate, currentUser, optionalAuthenticate, requireRole } from "./auth.middleware.js";
export { createAuthRouter, type AuthRateLimits } from "./auth.routes.js";
export { AuthService, type AuthServiceOptions } from "./auth.service.js";
export type { AuthSession, AuthUser, ClientContext } from "./auth.types.js";
export { BcryptPasswordHasher, type PasswordHasher } from "./password-hasher.js";
export { PrismaRefreshTokenRepository, type RefreshTokenRepository } from "./refresh-token.repository.js";
