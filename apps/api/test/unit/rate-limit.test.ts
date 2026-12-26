import request from "supertest";
import { describe, expect, it } from "vitest";
import { createRateLimiter } from "../../src/common/middleware/index.js";
import { createTestApp, silentLogger } from "../support/fakes.js";

describe("rate limiter (in-memory store)", () => {
  it("allows `limit` requests, then answers 429 RATE_LIMITED with Retry-After", async () => {
    const limiter = createRateLimiter(
      { name: "unit", windowMs: 60_000, limit: 3, failClosed: false },
      { logger: silentLogger },
    );
    const app = createTestApp({ globalRateLimiter: limiter });

    for (let i = 0; i < 3; i++) {
      const ok = await request(app).get("/api/v1/anything");
      expect(ok.status).toBe(404); // passed the limiter, reached routing
    }
    const limited = await request(app).get("/api/v1/anything");
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe("RATE_LIMITED");
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
    expect(Number(limited.headers["retry-after"])).toBeLessThanOrEqual(60);
    expect(limited.headers["ratelimit-policy"]).toContain("3-in-1min");
  });

  it("does not limit /health", async () => {
    const limiter = createRateLimiter(
      { name: "unit-health", windowMs: 60_000, limit: 1, failClosed: false },
      { logger: silentLogger },
    );
    const app = createTestApp({ globalRateLimiter: limiter });
    for (let i = 0; i < 5; i++) {
      expect((await request(app).get("/health")).status).toBe(200);
    }
  });

  it("can key on something other than IP (e.g. user ID)", async () => {
    const limiter = createRateLimiter(
      { name: "unit-key", windowMs: 60_000, limit: 1, failClosed: false, key: (req) => String(req.headers["x-user"]) },
      { logger: silentLogger },
    );
    const app = createTestApp({ globalRateLimiter: limiter });
    expect((await request(app).get("/api/v1/x").set("x-user", "a")).status).toBe(404);
    expect((await request(app).get("/api/v1/x").set("x-user", "b")).status).toBe(404);
    expect((await request(app).get("/api/v1/x").set("x-user", "a")).status).toBe(429);
  });
});
