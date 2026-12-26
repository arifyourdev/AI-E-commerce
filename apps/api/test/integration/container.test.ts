import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildContainer, type Container } from "../../src/container.js";
import { loadEnv } from "../../src/config/env.js";
import { deleteExpiredIdempotencyKeys } from "../../src/jobs/cleanup-idempotency-keys.job.js";
import { silentLogger } from "../support/fakes.js";
import { baseTestEnv } from "../support/test-keys.js";
import { TEST_DATABASE_URL, TEST_REDIS_URL, UNREACHABLE_REDIS_URL } from "../support/test-env.js";

const env = (redisUrl = TEST_REDIS_URL) =>
  loadEnv({ ...baseTestEnv, DATABASE_URL: TEST_DATABASE_URL, REDIS_URL: redisUrl });

let container: Container;
let app: Express;

beforeAll(async () => {
  container = buildContainer(env(), silentLogger);
  await container.connect();
  app = container.createHttpApp();
});

afterAll(async () => {
  await container.dispose();
});

describe("fully wired application (real Postgres + Redis)", () => {
  it("/ready reports database and Redis up", async () => {
    const res = await request(app).get("/ready");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ready", checks: { database: "up", redis: "up" } });
  });

  it("applies the global rate limit headers on /api routes", async () => {
    const res = await request(app).get("/api/v1/unknown");
    expect(res.status).toBe(404);
    expect(res.headers["ratelimit-policy"]).toContain("300-in-15min");
  });

  it("/ready is degraded (not failed) when Redis is unreachable", async () => {
    const degraded = buildContainer(env(UNREACHABLE_REDIS_URL), silentLogger);
    try {
      await degraded.connect(); // waits briefly for Redis, then starts anyway
      const degradedApp = degraded.createHttpApp();
      const res = await request(degradedApp).get("/ready");
      expect(res.status).toBe(200);
      expect(res.body.checks).toEqual({ database: "up", redis: "down" });
      // The global limiter fails open, so the API keeps serving.
      expect((await request(degradedApp).get("/api/v1/unknown")).status).toBe(404);
    } finally {
      await degraded.dispose();
    }
  });
});

describe("cleanup-idempotency-keys job", () => {
  it("deletes keys older than 24 hours and keeps newer ones", async () => {
    const { prisma } = container;
    const now = new Date("2026-12-18T12:00:00Z");
    const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);
    await prisma.idempotencyKey.createMany({
      data: [
        { scope: "u1", route: "POST /checkout", key: "old-1", requestHash: "a".repeat(64), createdAt: hoursAgo(25) },
        { scope: "u1", route: "POST /checkout", key: "old-2", requestHash: "a".repeat(64), createdAt: hoursAgo(48) },
        { scope: "u1", route: "POST /checkout", key: "new-1", requestHash: "a".repeat(64), createdAt: hoursAgo(23) },
      ],
    });

    expect(await deleteExpiredIdempotencyKeys(prisma, undefined, now)).toBe(2);
    const remaining = await prisma.idempotencyKey.findMany({ select: { key: true } });
    expect(remaining.map((r) => r.key)).toEqual(["new-1"]);
  });
});
