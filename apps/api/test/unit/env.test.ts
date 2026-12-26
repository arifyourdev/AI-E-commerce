import { describe, expect, it } from "vitest";
import { ConfigError, loadEnv } from "../../src/config/env.js";

const valid = {
  DATABASE_URL: "postgresql://app:pw@localhost:5433/shop",
  REDIS_URL: "redis://localhost:6379/0",
  APP_ORIGIN: "http://localhost:3000",
  JWT_PRIVATE_KEY_BASE64: "cHJpdmF0ZQ==",
  JWT_PUBLIC_KEY_BASE64: "cHVibGlj",
};

describe("loadEnv", () => {
  it("applies defaults and coerces numbers", () => {
    const env = loadEnv({ ...valid, PORT: "8080" });
    expect(env.PORT).toBe(8080);
    expect(env.NODE_ENV).toBe("development");
    expect(env.TRUST_PROXY).toBe(0);
    expect(env.RATE_LIMIT_GLOBAL_MAX).toBe(300);
  });

  it("rejects a missing DATABASE_URL with a readable message", () => {
    const { DATABASE_URL: _omit, ...rest } = valid;
    expect(() => loadEnv(rest)).toThrow(ConfigError);
    expect(() => loadEnv(rest)).toThrow(/DATABASE_URL/);
  });

  it("rejects a non-postgres database URL", () => {
    expect(() => loadEnv({ ...valid, DATABASE_URL: "mysql://localhost/shop" })).toThrow(/DATABASE_URL/);
  });

  it("reports every invalid variable at once", () => {
    try {
      loadEnv({ ...valid, PORT: "99999", NODE_ENV: "staging" });
      expect.unreachable();
    } catch (err) {
      expect((err as Error).message).toMatch(/PORT/);
      expect((err as Error).message).toMatch(/NODE_ENV/);
    }
  });

  it("applies auth defaults", () => {
    const env = loadEnv(valid);
    expect(env.ACCESS_TOKEN_TTL_SECONDS).toBe(900);
    expect(env.REFRESH_TOKEN_TTL_DAYS).toBe(7);
    expect(env.COOKIE_SECURE).toBe(true);
    expect(env.BCRYPT_COST).toBe(12);
    expect(env.LOGIN_LOCKOUT_THRESHOLD).toBe(10);
  });

  it("parses COOKIE_SECURE=false as a boolean and rejects other values", () => {
    expect(loadEnv({ ...valid, COOKIE_SECURE: "false" }).COOKIE_SECURE).toBe(false);
    expect(() => loadEnv({ ...valid, COOKIE_SECURE: "no" })).toThrow(/COOKIE_SECURE/);
  });

  it("refuses to start without JWT keys and says how to create them", () => {
    const { JWT_PRIVATE_KEY_BASE64: _a, ...rest } = valid;
    expect(() => loadEnv(rest)).toThrow(/JWT_PRIVATE_KEY_BASE64/);
    expect(() => loadEnv({ ...valid, JWT_PUBLIC_KEY_BASE64: "" })).toThrow(/keys:generate/);
  });

  it("parses ADMIN_DEV_ORIGINS as a list of URLs (empty by default)", () => {
    expect(loadEnv(valid).ADMIN_DEV_ORIGINS).toEqual([]);
    const env = loadEnv({ ...valid, ADMIN_DEV_ORIGINS: " http://localhost:5173 , http://127.0.0.1:5173" });
    expect(env.ADMIN_DEV_ORIGINS).toEqual(["http://localhost:5173", "http://127.0.0.1:5173"]);
    expect(() => loadEnv({ ...valid, ADMIN_DEV_ORIGINS: "localhost:5173" })).toThrow(/ADMIN_DEV_ORIGINS/);
  });

  it("refuses ADMIN_DEV_ORIGINS in production", () => {
    expect(() => loadEnv({ ...valid, NODE_ENV: "production", ADMIN_DEV_ORIGINS: "http://localhost:5173" })).toThrow(
      /development only/,
    );
    expect(loadEnv({ ...valid, NODE_ENV: "production" }).ADMIN_DEV_ORIGINS).toEqual([]);
  });

  it("rejects a bcrypt cost below 10", () => {
    expect(() => loadEnv({ ...valid, BCRYPT_COST: "4" })).toThrow(/BCRYPT_COST/);
  });
});
