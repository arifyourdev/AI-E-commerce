import { randomUUID } from "node:crypto";
import type { Db, TransactionRunner } from "../../common/db/prisma.js";
import { NotFoundError, RateLimitedError } from "../../common/errors/index.js";
import type { Logger } from "../../common/logger.js";
import { generateOpaqueToken, sha256Hex } from "../../common/security/tokens.js";
import type { Clock } from "../../common/time/clock.js";
import { toPublicUser, type PublicUser, type UserRecord, type UserRepository } from "../users/index.js";
import type { AccessTokenService } from "./access-token.js";
import { InvalidCredentialsError, RefreshTokenError } from "./auth.errors.js";
import type { LoginInput, RegisterInput } from "./auth.schemas.js";
import type { AuthSession, ClientContext } from "./auth.types.js";
import type { PasswordHasher } from "./password-hasher.js";
import type { RefreshTokenRepository } from "./refresh-token.repository.js";

export type AuthServiceOptions = {
  refreshTokenTtlDays: number;
  lockoutThreshold: number;
  lockoutMinutes: number;
  /**
   * How long after a rotation the OLD token is treated as a harmless
   * concurrent refresh (two tabs) instead of theft. Default 10 s.
   */
  rotationGraceMs?: number;
};

export type AuthServiceDeps = {
  users: UserRepository;
  refreshTokens: RefreshTokenRepository;
  hasher: PasswordHasher;
  accessTokens: AccessTokenService;
  transaction: TransactionRunner;
  clock: Clock;
  logger: Logger;
};

export class AuthService {
  private readonly graceMs: number;

  constructor(
    private readonly deps: AuthServiceDeps,
    private readonly options: AuthServiceOptions,
  ) {
    this.graceMs = options.rotationGraceMs ?? 10_000;
  }

  /** Creates an account and signs the new user in. */
  async register(input: RegisterInput, client: ClientContext): Promise<AuthSession> {
    const passwordHash = await this.deps.hasher.hash(input.password);
    const user = await this.deps.users.create({ email: input.email, name: input.name, passwordHash });
    this.deps.logger.info({ userId: user.id }, "user registered");
    return this.startSession(user, randomUUID(), client);
  }

  /**
   * Checks the credentials. Every failure looks the same to the caller
   * (same error, similar time), whether the email exists or not.
   */
  async login(input: LoginInput, client: ClientContext): Promise<AuthSession> {
    const { users, hasher, clock } = this.deps;
    const now = clock.now();
    const user = await users.findByEmail(input.email);

    if (!user) {
      await hasher.verifyDummy(input.password);
      throw new InvalidCredentialsError();
    }

    if (user.lockedUntil && user.lockedUntil > now) {
      // Same response as the per-email rate limit, so a lock does not
      // reveal that the account exists. Dummy check keeps timing similar.
      await hasher.verifyDummy(input.password);
      throw new RateLimitedError(secondsUntil(user.lockedUntil, now));
    }

    if (!(await hasher.verify(input.password, user.passwordHash))) {
      const lockUntil = new Date(now.getTime() + this.options.lockoutMinutes * 60_000);
      const lockedUntil = await users.recordFailedLogin(user.id, this.options.lockoutThreshold, lockUntil);
      if (lockedUntil && lockedUntil > now) {
        this.deps.logger.warn({ userId: user.id, lockedUntil }, "account locked after repeated failed logins");
      }
      throw new InvalidCredentialsError();
    }

    await users.recordSuccessfulLogin(user.id);
    if (hasher.needsRehash(user.passwordHash)) {
      // The cost setting was raised since this hash was made: upgrade it now,
      // while we have the plain password.
      await users.updatePasswordHash(user.id, await hasher.hash(input.password));
    }
    return this.startSession(user, randomUUID(), client);
  }

  /**
   * Exchanges a refresh token for a new access token AND a new refresh token
   * (rotation). Reusing an already-rotated token after the grace period is
   * treated as theft: every token of that login (the "family") is revoked.
   */
  async refresh(rawToken: string | undefined, client: ClientContext): Promise<AuthSession> {
    if (!rawToken) throw new RefreshTokenError("REFRESH_TOKEN_MISSING");
    const { refreshTokens, users, clock, logger } = this.deps;
    const now = clock.now();
    const token = await refreshTokens.findByHash(sha256Hex(rawToken));
    if (!token) throw new RefreshTokenError("REFRESH_TOKEN_INVALID");

    if (token.revokedAt) {
      if (!token.replacedById) throw new RefreshTokenError("REFRESH_TOKEN_REVOKED"); // logged out
      if (now.getTime() - token.revokedAt.getTime() <= this.graceMs) {
        throw new RefreshTokenError("REFRESH_TOKEN_ROTATED");
      }
      const revoked = await refreshTokens.revokeFamily(token.familyId, now);
      logger.warn(
        { userId: token.userId, familyId: token.familyId, revoked },
        "refresh token reuse detected; session family revoked",
      );
      throw new RefreshTokenError("REFRESH_TOKEN_REUSED");
    }

    if (token.expiresAt <= now) throw new RefreshTokenError("REFRESH_TOKEN_EXPIRED");

    const user = await users.findById(token.userId);
    if (!user) throw new RefreshTokenError("REFRESH_TOKEN_INVALID");

    return this.deps.transaction(async (tx) => {
      // Conditional revoke: if a concurrent request already rotated this
      // token, we lose here and change nothing.
      if (!(await refreshTokens.revokeIfActive(token.id, now, tx))) {
        throw new RefreshTokenError("REFRESH_TOKEN_ROTATED");
      }
      const session = await this.startSession(user, token.familyId, client, tx);
      await refreshTokens.setReplacedBy(token.id, session.refreshTokenId, tx);
      return session;
    });
  }

  /** Ends this session. Idempotent: an unknown or already revoked token is fine. */
  async logout(rawToken: string | undefined): Promise<void> {
    if (!rawToken) return;
    const token = await this.deps.refreshTokens.findByHash(sha256Hex(rawToken));
    if (token) await this.deps.refreshTokens.revokeIfActive(token.id, this.deps.clock.now());
  }

  /** Ends every session of the user (e.g. "sign out everywhere", password change). */
  async logoutAll(userId: string): Promise<number> {
    return this.deps.refreshTokens.revokeAllForUser(userId, this.deps.clock.now());
  }

  async getProfile(userId: string): Promise<PublicUser> {
    const user = await this.deps.users.findById(userId);
    if (!user) throw new NotFoundError("User");
    return toPublicUser(user);
  }

  private async startSession(
    user: UserRecord,
    familyId: string,
    client: ClientContext,
    db?: Db,
  ): Promise<AuthSession & { refreshTokenId: string }> {
    const now = this.deps.clock.now();
    const refreshToken = generateOpaqueToken();
    const refreshTokenExpiresAt = new Date(now.getTime() + this.options.refreshTokenTtlDays * 86_400_000);
    const stored = await this.deps.refreshTokens.create(
      {
        userId: user.id,
        familyId,
        tokenHash: sha256Hex(refreshToken),
        expiresAt: refreshTokenExpiresAt,
        ...(client.userAgent ? { userAgent: client.userAgent } : {}),
        ...(client.ip ? { ip: client.ip } : {}),
      },
      db,
    );
    const accessToken = await this.deps.accessTokens.sign({ id: user.id, role: user.role });
    return {
      user: toPublicUser(user),
      accessToken,
      expiresIn: this.deps.accessTokens.ttlSeconds,
      refreshToken,
      refreshTokenExpiresAt,
      refreshTokenId: stored.id,
    };
  }
}

function secondsUntil(future: Date, now: Date): number {
  return Math.max(1, Math.ceil((future.getTime() - now.getTime()) / 1000));
}
