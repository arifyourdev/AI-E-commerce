import type { Express } from "express";
import request, { type Response } from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadEnv } from "../../src/config/env.js";
import { buildContainer, type Container } from "../../src/container.js";
import { FakeClock } from "../../src/common/time/clock.js";
import { deleteExpiredRefreshTokens } from "../../src/jobs/cleanup-refresh-tokens.job.js";
import { PrismaRefreshTokenRepository } from "../../src/modules/auth/index.js";
import { silentLogger } from "../support/fakes.js";
import { baseTestEnv, TEST_APP_ORIGIN } from "../support/test-keys.js";
import { TEST_DATABASE_URL, TEST_REDIS_URL, UNREACHABLE_REDIS_URL } from "../support/test-env.js";

/**
 * End-to-end tests of the auth module through HTTP, against real Postgres
 * and Redis. A FakeClock controls access-token expiry, refresh-token expiry,
 * the rotation grace window and account lockout.
 */
const env = (overrides: Record<string, string> = {}) =>
  loadEnv({
    ...baseTestEnv,
    DATABASE_URL: TEST_DATABASE_URL,
    REDIS_URL: TEST_REDIS_URL,
    COOKIE_SECURE: "true",
    // Generous by default; the rate-limit tests build their own container.
    RATE_LIMIT_LOGIN_IP_MAX: "1000",
    RATE_LIMIT_LOGIN_EMAIL_MAX: "1000",
    RATE_LIMIT_REGISTER_MAX: "1000",
    LOGIN_LOCKOUT_THRESHOLD: "3",
    LOGIN_LOCKOUT_MINUTES: "15",
    ...overrides,
  });

const PASSWORD = "correct horse 1";

let clock: FakeClock;
let container: Container;
let app: Express;

beforeAll(async () => {
  clock = new FakeClock();
  container = buildContainer(env(), silentLogger, { clock });
  await container.connect();
  app = container.createHttpApp();
});

async function resetState() {
  await container.prisma.refreshToken.deleteMany();
  await container.prisma.user.deleteMany();
  await container.redis.flushdb(); // rate-limit counters
}

afterAll(async () => {
  await resetState(); // leave nothing behind for other test files
  await container.dispose();
});

beforeEach(async () => {
  clock.set(new Date()); // back to real "now" (the container holds this same clock)
  await resetState();
});

// ---------------------------------------------------------------------------

function refreshCookie(res: Response): { value: string; raw: string } | undefined {
  const raw = ([] as string[]).concat(res.headers["set-cookie"] ?? []).find((c) => c.startsWith("rt="));
  if (!raw) return undefined;
  return { value: raw.slice(3, raw.indexOf(";")), raw };
}

const register = (email = "alice@example.com", password = PASSWORD, name = "Alice") =>
  request(app).post("/api/v1/auth/register").send({ email, password, name });

const login = (email = "alice@example.com", password = PASSWORD, target = app) =>
  request(target).post("/api/v1/auth/login").send({ email, password });

const refresh = (cookie?: string) => {
  const req = request(app).post("/api/v1/auth/refresh").set("X-Requested-With", "fetch").set("Origin", TEST_APP_ORIGIN);
  return cookie === undefined ? req : req.set("Cookie", `rt=${cookie}`);
};

// ---------------------------------------------------------------------------

describe("POST /api/v1/auth/register", () => {
  it("creates the account, returns an access token and sets the refresh cookie", async () => {
    const res = await register("  Alice@Example.COM ");
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      user: { email: "alice@example.com", name: "Alice", role: "CUSTOMER" },
      tokenType: "Bearer",
      expiresIn: 900,
    });
    expect(res.body.accessToken).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(res.body).not.toHaveProperty("refreshToken");
    expect(res.body.user).not.toHaveProperty("passwordHash");

    const cookie = refreshCookie(res)!;
    expect(cookie.value).toMatch(/^[\w-]{43}$/); // 32 random bytes, base64url
    expect(cookie.raw).toMatch(/HttpOnly/);
    expect(cookie.raw).toMatch(/Secure/);
    expect(cookie.raw).toMatch(/SameSite=Strict/);
    expect(cookie.raw).toMatch(/Path=\/api\/v1\/auth/);
  });

  it("stores a bcrypt hash and only the SHA-256 of the refresh token", async () => {
    const res = await register();
    const user = await container.prisma.user.findUniqueOrThrow({ where: { email: "alice@example.com" } });
    expect(user.passwordHash).toMatch(/^\$2[aby]\$10\$/);
    const stored = await container.prisma.refreshToken.findFirstOrThrow({ where: { userId: user.id } });
    expect(stored.tokenHash).not.toBe(refreshCookie(res)!.value);
    expect(stored.tokenHash).toHaveLength(64);
  });

  it("rejects a duplicate email regardless of case with 409 EMAIL_TAKEN", async () => {
    await register();
    const res = await register("ALICE@example.com");
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("EMAIL_TAKEN");
  });

  it("rejects a client-chosen role (mass assignment)", async () => {
    const res = await request(app)
      .post("/api/v1/auth/register")
      .send({ email: "eve@example.com", password: PASSWORD, name: "Eve", role: "ADMIN" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_FAILED");
    expect(await container.prisma.user.count()).toBe(0);
  });

  it("returns every validation problem at once", async () => {
    const res = await request(app).post("/api/v1/auth/register").send({ email: "bad", password: "short", name: "" });
    expect(res.status).toBe(400);
    const paths = (res.body.error.details as Array<{ path: string }>).map((d) => d.path);
    expect(paths).toEqual(expect.arrayContaining(["email", "password", "name"]));
  });
});

describe("POST /api/v1/auth/login", () => {
  beforeEach(async () => {
    await register();
  });

  it("signs in with the right password", async () => {
    const res = await login("ALICE@example.com");
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe("alice@example.com");
    expect(refreshCookie(res)).toBeDefined();
  });

  it("answers a wrong password and an unknown email identically", async () => {
    const wrong = await login("alice@example.com", "wrong password 1");
    const unknown = await login("nobody@example.com", "wrong password 1");
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    const strip = (b: { error: Record<string, unknown> }) => ({ ...b.error, requestId: undefined });
    expect(strip(wrong.body)).toEqual(strip(unknown.body));
    expect(wrong.body.error.code).toBe("INVALID_CREDENTIALS");
  });

  it("locks the account after the threshold, even for the right password, then unlocks", async () => {
    for (let i = 0; i < 3; i++) expect((await login("alice@example.com", "wrong password 1")).status).toBe(401);

    const locked = await login();
    expect(locked.status).toBe(429);
    expect(locked.body.error.code).toBe("RATE_LIMITED");
    expect(locked.headers["retry-after"]).toBe("900");

    clock.advance(15 * 60_000 + 1_000);
    expect((await login()).status).toBe(200);
    const user = await container.prisma.user.findUniqueOrThrow({ where: { email: "alice@example.com" } });
    expect(user.failedLoginCount).toBe(0);
    expect(user.lockedUntil).toBeNull();
  });

  it("counts concurrent failures atomically", async () => {
    await Promise.all(Array.from({ length: 2 }, () => login("alice@example.com", "wrong password 1")));
    const user = await container.prisma.user.findUniqueOrThrow({ where: { email: "alice@example.com" } });
    expect(user.failedLoginCount).toBe(2);
  });
});

describe("login rate limits", () => {
  let limited: Container;
  let limitedApp: Express;

  beforeAll(async () => {
    limited = buildContainer(
      env({ RATE_LIMIT_LOGIN_EMAIL_MAX: "3", RATE_LIMIT_LOGIN_IP_MAX: "8", LOGIN_LOCKOUT_THRESHOLD: "100" }),
      silentLogger,
    );
    await limited.connect();
    limitedApp = limited.createHttpApp();
  });

  afterAll(async () => {
    await limited.dispose();
  });

  it("limits failed attempts per email; successful logins do not count", async () => {
    await register();
    for (let i = 0; i < 2; i++) expect((await login("alice@example.com", PASSWORD, limitedApp)).status).toBe(200);
    for (let i = 0; i < 3; i++) {
      expect((await login("alice@example.com", "wrong password 1", limitedApp)).status).toBe(401);
    }
    const blocked = await login("alice@example.com", PASSWORD, limitedApp);
    expect(blocked.status).toBe(429);
    expect(blocked.headers["retry-after"]).toBeDefined();
    // Another email is not affected by Alice's counter.
    expect((await login("bob@example.com", "wrong password 1", limitedApp)).status).toBe(401);
  });

  it("also limits unknown emails, so the limit reveals nothing", async () => {
    for (let i = 0; i < 3; i++) await login("ghost@example.com", "x", limitedApp);
    expect((await login("ghost@example.com", "x", limitedApp)).status).toBe(429);
  });

  it("limits all login attempts per IP", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 9; i++) statuses.push((await login(`user${i}@example.com`, "x", limitedApp)).status);
    expect(statuses.slice(0, 8).every((s) => s === 401)).toBe(true);
    expect(statuses[8]).toBe(429);
  });

  it("fails closed (503) when Redis is unreachable", async () => {
    const down = buildContainer(env({ REDIS_URL: UNREACHABLE_REDIS_URL }), silentLogger);
    try {
      await down.connect();
      const res = await login("alice@example.com", PASSWORD, down.createHttpApp());
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe("RATE_LIMIT_UNAVAILABLE");
    } finally {
      await down.dispose();
    }
  });
});

describe("POST /api/v1/auth/refresh", () => {
  let first: string;
  beforeEach(async () => {
    first = refreshCookie(await register())!.value;
  });

  it("rotates the refresh token and returns a new access token", async () => {
    const res = await refresh(first);
    expect(res.status).toBe(200);
    expect(res.body.accessToken).toBeDefined();
    const next = refreshCookie(res)!.value;
    expect(next).not.toBe(first);

    const rows = await container.prisma.refreshToken.findMany({ orderBy: { createdAt: "asc" } });
    expect(rows).toHaveLength(2);
    expect(rows[0]!.revokedAt).not.toBeNull();
    expect(rows[0]!.replacedById).toBe(rows[1]!.id);
    expect(rows[1]!.familyId).toBe(rows[0]!.familyId);
  });

  it("treats the old token within the grace window as a concurrent refresh", async () => {
    const next = refreshCookie(await refresh(first))!.value;
    clock.advance(5_000);
    const res = await refresh(first);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("REFRESH_TOKEN_ROTATED");
    expect(refreshCookie(res)).toBeUndefined(); // the browser's new cookie is left alone
    expect((await refresh(next)).status).toBe(200);
  });

  it("treats reuse after the grace window as theft and ends the whole session family", async () => {
    const next = refreshCookie(await refresh(first))!.value;
    clock.advance(60_000);
    const res = await refresh(first);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("REFRESH_TOKEN_REUSED");
    expect(refreshCookie(res)?.raw).toMatch(/Expires=Thu, 01 Jan 1970/); // cookie cleared
    expect((await refresh(next)).body.error.code).toBe("REFRESH_TOKEN_REVOKED");
    expect(await container.prisma.refreshToken.count({ where: { revokedAt: null } })).toBe(0);
  });

  it("lets exactly one of several concurrent refreshes win", async () => {
    const results = await Promise.all(Array.from({ length: 5 }, () => refresh(first)));
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 401, 401, 401, 401]);
    for (const r of results.filter((r) => r.status === 401)) {
      expect(r.body.error.code).toBe("REFRESH_TOKEN_ROTATED");
    }
    expect(await container.prisma.refreshToken.count({ where: { revokedAt: null } })).toBe(1);
  });

  it("rejects an expired refresh token", async () => {
    clock.advance(7 * 86_400_000 + 1_000);
    expect((await refresh(first)).body.error.code).toBe("REFRESH_TOKEN_EXPIRED");
  });

  it("returns 401 without a cookie", async () => {
    const res = await refresh();
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("REFRESH_TOKEN_MISSING");
  });

  it("blocks cross-site requests (CSRF)", async () => {
    const noHeader = await request(app).post("/api/v1/auth/refresh").set("Cookie", `rt=${first}`);
    expect(noHeader.status).toBe(403);
    const foreign = await request(app)
      .post("/api/v1/auth/refresh")
      .set("Cookie", `rt=${first}`)
      .set("X-Requested-With", "fetch")
      .set("Origin", "https://evil.example");
    expect(foreign.status).toBe(403);
    // The token was not used.
    expect((await refresh(first)).status).toBe(200);
  });
});

describe("ADMIN_DEV_ORIGINS (admin app dev server)", () => {
  const DEV_ORIGIN = "http://localhost:5173";
  let devContainer: Container;
  let devApp: Express;

  beforeAll(async () => {
    devContainer = buildContainer(env({ ADMIN_DEV_ORIGINS: DEV_ORIGIN }), silentLogger, { clock });
    await devContainer.connect();
    devApp = devContainer.createHttpApp();
  });
  afterAll(async () => {
    await devContainer.dispose();
  });

  it("lets the sign-in cookie routes accept the configured dev origin", async () => {
    const token = refreshCookie(await register())!.value;
    const res = await request(devApp)
      .post("/api/v1/auth/refresh")
      .set("Cookie", `rt=${token}`)
      .set("X-Requested-With", "fetch")
      .set("Origin", DEV_ORIGIN);
    expect(res.status).toBe(200);
  });

  it("is not accepted by the default app, nor by cart writes", async () => {
    const token = refreshCookie(await register())!.value;
    const res = await request(app)
      .post("/api/v1/auth/refresh")
      .set("Cookie", `rt=${token}`)
      .set("X-Requested-With", "fetch")
      .set("Origin", DEV_ORIGIN);
    expect(res.status).toBe(403);
    const cart = await request(devApp)
      .post("/api/v1/cart/items")
      .set("X-Requested-With", "fetch")
      .set("Origin", DEV_ORIGIN)
      .send({});
    expect(cart.status).toBe(403);
  });
});

describe("logout", () => {
  it("POST /auth/logout ends the session and clears the cookie (idempotent)", async () => {
    const token = refreshCookie(await register())!.value;
    const res = await request(app)
      .post("/api/v1/auth/logout")
      .set("X-Requested-With", "fetch")
      .set("Cookie", `rt=${token}`);
    expect(res.status).toBe(204);
    expect(refreshCookie(res)?.raw).toMatch(/Expires=Thu, 01 Jan 1970/);
    expect((await refresh(token)).body.error.code).toBe("REFRESH_TOKEN_REVOKED");

    const again = await request(app).post("/api/v1/auth/logout").set("X-Requested-With", "fetch");
    expect(again.status).toBe(204);
  });

  it("POST /auth/logout-all ends every session of the user", async () => {
    const first = await register();
    const second = await login();
    const res = await request(app)
      .post("/api/v1/auth/logout-all")
      .set("Authorization", `Bearer ${second.body.accessToken as string}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ revokedSessions: 2 });
    expect((await refresh(refreshCookie(first)!.value)).status).toBe(401);
    expect((await refresh(refreshCookie(second)!.value)).status).toBe(401);
  });

  it("POST /auth/logout-all requires an access token", async () => {
    expect((await request(app).post("/api/v1/auth/logout-all")).status).toBe(401);
  });
});

describe("GET /api/v1/me", () => {
  it("returns the profile for a valid access token", async () => {
    const { body } = await register();
    const res = await request(app).get("/api/v1/me").set("Authorization", `Bearer ${body.accessToken as string}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ user: body.user });
  });

  it("returns 401 without a token", async () => {
    expect((await request(app).get("/api/v1/me")).status).toBe(401);
  });

  it("returns 401 TOKEN_EXPIRED after 15 minutes; refresh gets a working token", async () => {
    const reg = await register();
    clock.advance(15 * 60_000 + 1_000);
    const expired = await request(app).get("/api/v1/me").set("Authorization", `Bearer ${reg.body.accessToken as string}`);
    expect(expired.status).toBe(401);
    expect(expired.body.error.code).toBe("TOKEN_EXPIRED");

    const renewed = await refresh(refreshCookie(reg)!.value);
    const ok = await request(app).get("/api/v1/me").set("Authorization", `Bearer ${renewed.body.accessToken as string}`);
    expect(ok.status).toBe(200);
  });
});

describe("cleanup-refresh-tokens job", () => {
  it("deletes tokens that expired more than a day ago and keeps the rest", async () => {
    await register();
    const user = await container.prisma.user.findFirstOrThrow();
    const now = new Date("2026-12-18T12:00:00Z");
    const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);
    await container.prisma.refreshToken.createMany({
      data: [
        { userId: user.id, familyId: user.id, tokenHash: "a".repeat(64), expiresAt: daysAgo(2) },
        { userId: user.id, familyId: user.id, tokenHash: "b".repeat(64), expiresAt: daysAgo(0.5) },
      ],
    });
    const repo = new PrismaRefreshTokenRepository(container.prisma);
    expect(await deleteExpiredRefreshTokens(repo, now)).toBe(1);
    const left = await container.prisma.refreshToken.findMany({ select: { tokenHash: true } });
    expect(left.map((t) => t.tokenHash)).not.toContain("a".repeat(64));
    expect(left).toHaveLength(2); // the registration token + the half-day-expired one
  });
});
