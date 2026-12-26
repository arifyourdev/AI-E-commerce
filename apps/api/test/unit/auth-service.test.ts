import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TransactionRunner } from "../../src/common/db/prisma.js";
import { FakeClock } from "../../src/common/time/clock.js";
import { sha256Hex } from "../../src/common/security/tokens.js";
import {
  AccessTokenService,
  AuthService,
  loadJwtKeys,
  type PasswordHasher,
  type RefreshTokenRepository,
} from "../../src/modules/auth/index.js";
import type { RefreshTokenRecord } from "../../src/modules/auth/refresh-token.repository.js";
import type { UserRecord, UserRepository } from "../../src/modules/users/index.js";
import { silentLogger } from "../support/fakes.js";
import { testKeys } from "../support/test-keys.js";

/** Plain-text "hashes" ("hashed:<password>:<cost>") keep these tests fast; bcrypt is tested separately. */
class FakeHasher implements PasswordHasher {
  dummyCalls = 0;
  constructor(private readonly cost = 12) {}
  async hash(p: string) { return `hashed:${p}:${this.cost}`; }
  async verify(p: string, h: string) { return h.startsWith(`hashed:${p}:`); }
  async verifyDummy() { this.dummyCalls++; }
  needsRehash(h: string) { return Number(h.split(":").at(-1)) < this.cost; }
}

class MemoryUsers implements UserRepository {
  rows = new Map<string, UserRecord>();
  async findById(id: string) { return this.rows.get(id) ?? null; }
  async findByEmail(email: string) { return [...this.rows.values()].find((u) => u.email === email) ?? null; }
  async create(d: { email: string; name: string; passwordHash: string }) {
    const user: UserRecord = { id: randomUUID(), role: "CUSTOMER", failedLoginCount: 0, lockedUntil: null, createdAt: new Date(), ...d };
    this.rows.set(user.id, user);
    return user;
  }
  async updatePasswordHash(id: string, passwordHash: string) { this.rows.get(id)!.passwordHash = passwordHash; }
  async recordSuccessfulLogin(id: string) { Object.assign(this.rows.get(id)!, { failedLoginCount: 0, lockedUntil: null }); }
  async recordFailedLogin(id: string, threshold: number, lockUntil: Date) {
    const u = this.rows.get(id)!;
    u.failedLoginCount++;
    if (u.failedLoginCount >= threshold) Object.assign(u, { failedLoginCount: 0, lockedUntil: lockUntil });
    return u.lockedUntil;
  }
  // Admin-only methods; not used by AuthService.
  async search() { return { items: [], hasMore: false }; }
  async lockAdmins() { return []; }
  async setRole() { throw new Error("not used"); }
}

class MemoryRefreshTokens implements RefreshTokenRepository {
  rows = new Map<string, RefreshTokenRecord & { tokenHash: string }>();
  async create(d: { userId: string; familyId: string; tokenHash: string; expiresAt: Date }) {
    const row = { id: randomUUID(), revokedAt: null, replacedById: null, ...d };
    this.rows.set(row.id, row);
    return row;
  }
  async findByHash(h: string) { return [...this.rows.values()].find((r) => r.tokenHash === h) ?? null; }
  async revokeIfActive(id: string, now: Date) {
    const r = this.rows.get(id);
    if (!r || r.revokedAt) return false;
    r.revokedAt = now;
    return true;
  }
  async setReplacedBy(id: string, replacedById: string) { this.rows.get(id)!.replacedById = replacedById; }
  async revokeFamily(familyId: string, now: Date) {
    let n = 0;
    for (const r of this.rows.values()) if (r.familyId === familyId && !r.revokedAt) { r.revokedAt = now; n++; }
    return n;
  }
  async revokeAllForUser(userId: string, now: Date) {
    let n = 0;
    for (const r of this.rows.values()) if (r.userId === userId && !r.revokedAt) { r.revokedAt = now; n++; }
    return n;
  }
  async deleteExpired() { return 0; }
}

const client = { ip: "203.0.113.7", userAgent: "vitest" };
const input = { email: "alice@example.com", password: "correct horse 1", name: "Alice" };

let clock: FakeClock;
let users: MemoryUsers;
let tokens: MemoryRefreshTokens;
let hasher: FakeHasher;
let auth: AuthService;
let accessTokens: AccessTokenService;

beforeEach(() => {
  clock = new FakeClock(new Date("2026-12-18T12:00:00Z"));
  users = new MemoryUsers();
  tokens = new MemoryRefreshTokens();
  hasher = new FakeHasher();
  accessTokens = new AccessTokenService(
    loadJwtKeys(testKeys.privateBase64, testKeys.publicBase64),
    { issuer: "shop-api", audience: "shop", ttlSeconds: 900 },
    clock,
  );
  const transaction: TransactionRunner = (fn) => fn({} as never);
  auth = new AuthService(
    { users, refreshTokens: tokens, hasher, accessTokens, transaction, clock, logger: silentLogger },
    { refreshTokenTtlDays: 7, lockoutThreshold: 3, lockoutMinutes: 15 },
  );
});

describe("AuthService.register", () => {
  it("stores a hash (never the password) and starts a session", async () => {
    const session = await auth.register(input, client);
    const stored = [...users.rows.values()][0]!;
    expect(stored.passwordHash).not.toBe(input.password);
    expect(session.user).toMatchObject({ email: input.email, role: "CUSTOMER" });
    expect(await accessTokens.verify(session.accessToken)).toEqual({ id: stored.id, role: "CUSTOMER" });
    // Only the SHA-256 of the refresh token is stored.
    const row = [...tokens.rows.values()][0]!;
    expect(row.tokenHash).toBe(sha256Hex(session.refreshToken));
    expect(session.refreshTokenExpiresAt).toEqual(new Date("2026-12-25T12:00:00Z"));
  });
});

describe("AuthService.login", () => {
  beforeEach(async () => {
    await auth.register(input, client);
  });

  it("succeeds with the right password", async () => {
    const session = await auth.login({ email: input.email, password: input.password }, client);
    expect(session.user.email).toBe(input.email);
  });

  it("runs a dummy hash check for an unknown email (no timing oracle)", async () => {
    await expect(auth.login({ email: "nobody@example.com", password: "x" }, client)).rejects.toMatchObject({
      code: "INVALID_CREDENTIALS",
    });
    expect(hasher.dummyCalls).toBe(1);
  });

  it("gives the same error for a wrong password as for an unknown email", async () => {
    const wrong = await auth.login({ email: input.email, password: "nope" }, client).catch((e: unknown) => e);
    const unknown = await auth.login({ email: "x@example.com", password: "nope" }, client).catch((e: unknown) => e);
    expect(wrong).toMatchObject({ status: 401, code: "INVALID_CREDENTIALS", message: "Invalid email or password." });
    expect(unknown).toMatchObject({ status: 401, code: "INVALID_CREDENTIALS", message: "Invalid email or password." });
  });

  it("locks the account after the threshold, even for the right password, then unlocks", async () => {
    for (let i = 0; i < 3; i++) {
      await expect(auth.login({ email: input.email, password: "nope" }, client)).rejects.toMatchObject({ status: 401 });
    }
    await expect(auth.login({ email: input.email, password: input.password }, client)).rejects.toMatchObject({
      status: 429,
      code: "RATE_LIMITED",
      retryAfterSeconds: 900,
    });
    clock.advance(15 * 60_000 + 1);
    await expect(auth.login({ email: input.email, password: input.password }, client)).resolves.toBeDefined();
  });

  it("re-hashes a password stored with a lower cost", async () => {
    const user = [...users.rows.values()][0]!;
    user.passwordHash = `hashed:${input.password}:10`;
    const update = vi.spyOn(users, "updatePasswordHash");
    await auth.login({ email: input.email, password: input.password }, client);
    expect(update).toHaveBeenCalledWith(user.id, `hashed:${input.password}:12`);
  });
});

describe("AuthService.refresh", () => {
  let first: string;
  beforeEach(async () => {
    first = (await auth.register(input, client)).refreshToken;
  });

  it("rotates: new token works, old one is revoked and linked", async () => {
    const next = await auth.refresh(first, client);
    expect(next.refreshToken).not.toBe(first);
    const old = await tokens.findByHash(sha256Hex(first));
    const fresh = await tokens.findByHash(sha256Hex(next.refreshToken));
    expect(old?.revokedAt).not.toBeNull();
    expect(old?.replacedById).toBe(fresh?.id);
    expect(fresh?.familyId).toBe(old?.familyId);
  });

  it("treats re-use within the grace window as a concurrent refresh (family kept)", async () => {
    const next = await auth.refresh(first, client);
    clock.advance(5_000);
    await expect(auth.refresh(first, client)).rejects.toMatchObject({ code: "REFRESH_TOKEN_ROTATED" });
    await expect(auth.refresh(next.refreshToken, client)).resolves.toBeDefined();
  });

  it("treats re-use after the grace window as theft and revokes the whole family", async () => {
    const next = await auth.refresh(first, client);
    clock.advance(11_000);
    await expect(auth.refresh(first, client)).rejects.toMatchObject({ code: "REFRESH_TOKEN_REUSED" });
    // The newer token (held by the thief or the user) is dead too.
    await expect(auth.refresh(next.refreshToken, client)).rejects.toMatchObject({ code: "REFRESH_TOKEN_REVOKED" });
  });

  it.each([
    [undefined, "REFRESH_TOKEN_MISSING"],
    ["unknown-token", "REFRESH_TOKEN_INVALID"],
  ])("rejects %s with %s", async (raw, code) => {
    await expect(auth.refresh(raw, client)).rejects.toMatchObject({ status: 401, code });
  });

  it("rejects an expired token", async () => {
    clock.advance(7 * 86_400_000);
    await expect(auth.refresh(first, client)).rejects.toMatchObject({ code: "REFRESH_TOKEN_EXPIRED" });
  });

  it("rejects a logged-out token as REVOKED", async () => {
    await auth.logout(first);
    await expect(auth.refresh(first, client)).rejects.toMatchObject({ code: "REFRESH_TOKEN_REVOKED" });
  });
});

describe("AuthService.logout / logoutAll", () => {
  it("logout is idempotent", async () => {
    const { refreshToken } = await auth.register(input, client);
    await auth.logout(refreshToken);
    await auth.logout(refreshToken);
    await auth.logout(undefined);
    await auth.logout("never-issued");
  });

  it("logoutAll revokes every session of the user", async () => {
    const { user } = await auth.register(input, client);
    await auth.login({ email: input.email, password: input.password }, client);
    expect(await auth.logoutAll(user.id)).toBe(2);
  });
});
