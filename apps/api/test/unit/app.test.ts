import request from "supertest";
import { describe, expect, it } from "vitest";
import { createTestApp } from "../support/fakes.js";

const fail = async () => {
  throw new Error("down");
};
const hang = () => new Promise<void>(() => {});

describe("health endpoints", () => {
  it("/health is always ok", async () => {
    const res = await request(createTestApp({ health: { checkDatabase: fail, checkRedis: fail } })).get("/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
  });

  it("/ready is ready when everything is up", async () => {
    const res = await request(createTestApp()).get("/ready");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ready", checks: { database: "up", redis: "up" } });
  });

  it("/ready is degraded (still 200) when only Redis is down", async () => {
    const app = createTestApp({ health: { checkDatabase: async () => {}, checkRedis: fail } });
    const res = await request(app).get("/ready");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("degraded");
  });

  it("/ready is 503 when the database is down", async () => {
    const app = createTestApp({ health: { checkDatabase: fail, checkRedis: async () => {} } });
    const res = await request(app).get("/ready");
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: "not_ready", checks: { database: "down", redis: "up" } });
  });

  it("/ready treats a hanging check as down after the timeout", async () => {
    const app = createTestApp({ health: { checkDatabase: hang, checkRedis: async () => {}, timeoutMs: 50 } });
    const res = await request(app).get("/ready");
    expect(res.status).toBe(503);
  });
});

describe("security headers and request IDs", () => {
  const app = createTestApp();

  it("sets helmet headers and hides x-powered-by", async () => {
    const res = await request(app).get("/health");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-security-policy"]).toBeDefined();
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });

  it("reuses a safe incoming X-Request-Id", async () => {
    const res = await request(app).get("/health").set("X-Request-Id", "abc-123");
    expect(res.headers["x-request-id"]).toBe("abc-123");
  });

  it("replaces an unsafe X-Request-Id with a new UUID", async () => {
    const res = await request(app).get("/health").set("X-Request-Id", "<script>alert(1)</script>");
    expect(res.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
  });
});
