import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RedisCache } from "../../src/common/cache/cache.js";
import { createRedis, waitForRedis, type Redis } from "../../src/common/cache/redis.js";
import { createRateLimiter } from "../../src/common/middleware/index.js";
import { createTestApp, silentLogger } from "../support/fakes.js";
import { TEST_REDIS_URL, UNREACHABLE_REDIS_URL } from "../support/test-env.js";

let redis: Redis;
let deadRedis: Redis;

beforeAll(async () => {
  redis = createRedis(TEST_REDIS_URL, silentLogger);
  expect(await waitForRedis(redis, 5_000)).toBe(true);
  deadRedis = createRedis(UNREACHABLE_REDIS_URL, silentLogger);
});

afterAll(async () => {
  await redis.quit();
  expect(await waitForRedis(deadRedis, 200)).toBe(false); // never becomes ready
  deadRedis.disconnect();
});

describe("RedisCache", () => {
  it("getOrSet loads once, then serves from Redis", async () => {
    const cache = new RedisCache(redis, silentLogger);
    let loads = 0;
    const load = async () => {
      loads++;
      return { name: "Mug", priceCents: 1499 };
    };
    expect(await cache.getOrSet("it:product:1", 60, load)).toEqual({ name: "Mug", priceCents: 1499 });
    expect(await cache.getOrSet("it:product:1", 60, load)).toEqual({ name: "Mug", priceCents: 1499 });
    expect(loads).toBe(1);
    expect(await redis.ttl("cache:it:product:1")).toBeGreaterThan(50);
  });

  it("del removes entries; incr counts", async () => {
    const cache = new RedisCache(redis, silentLogger);
    await cache.set("it:x", 1, 60);
    await cache.del("it:x");
    expect(await cache.get("it:x")).toBeUndefined();
    expect(await cache.incr("it:gen")).toBe(1);
    expect(await cache.incr("it:gen")).toBe(2);
  });

  it("fails open when Redis is down: loader result returned, no error", async () => {
    const cache = new RedisCache(deadRedis, silentLogger);
    const started = Date.now();
    expect(await cache.getOrSet("k", 60, async () => "from-db")).toBe("from-db");
    await expect(cache.del("k")).resolves.toBeUndefined();
    expect(await cache.incr("k")).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(3_000); // fails fast, does not hang
  });
});

describe("Redis-backed rate limiter", () => {
  it("shares one counter across API instances", async () => {
    const policy = { name: `shared-${Date.now()}`, windowMs: 60_000, limit: 2, failClosed: false };
    // Two separate apps = two API instances, same Redis.
    const instanceA = createTestApp({ globalRateLimiter: createRateLimiter(policy, { redis, logger: silentLogger }) });
    const instanceB = createTestApp({ globalRateLimiter: createRateLimiter(policy, { redis, logger: silentLogger }) });

    expect((await request(instanceA).get("/api/v1/x")).status).toBe(404);
    expect((await request(instanceB).get("/api/v1/x")).status).toBe(404);
    const third = await request(instanceA).get("/api/v1/x");
    expect(third.status).toBe(429);
    expect(third.body.error.code).toBe("RATE_LIMITED");
  });

  it("fail-open policy lets requests through when Redis is down", async () => {
    const limiter = createRateLimiter(
      { name: "open", windowMs: 60_000, limit: 1, failClosed: false },
      { redis: deadRedis, logger: silentLogger },
    );
    const app = createTestApp({ globalRateLimiter: limiter });
    expect((await request(app).get("/api/v1/x")).status).toBe(404);
    expect((await request(app).get("/api/v1/x")).status).toBe(404);
  });

  it("fail-closed policy rejects with 503 RATE_LIMIT_UNAVAILABLE when Redis is down", async () => {
    const limiter = createRateLimiter(
      { name: "closed", windowMs: 60_000, limit: 100, failClosed: true },
      { redis: deadRedis, logger: silentLogger },
    );
    const app = createTestApp({ globalRateLimiter: limiter });
    const res = await request(app).get("/api/v1/x");
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("RATE_LIMIT_UNAVAILABLE");
  });
});
