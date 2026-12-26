import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPrisma, type PrismaClient } from "../../src/common/db/prisma.js";
import { IdempotencyStore, STALE_AFTER_MS, type IdempotencyId } from "../../src/common/idempotency/idempotency.js";
import { FakeClock } from "../../src/common/time/clock.js";
import { TEST_DATABASE_URL } from "../support/test-env.js";

/** The idempotency store's edge cases against real Postgres (architecture §7). */
let prisma: PrismaClient;
const clock = new FakeClock(new Date("2026-12-18T12:00:00Z"));
let store: IdempotencyStore;
/** request_hash is CHAR(64): real values are SHA-256 hex, so the test uses 64-character values too. */
const H1 = "a".repeat(64);
const H2 = "b".repeat(64);
const id: IdempotencyId = { scope: "user:test", route: "POST /api/v1/test", key: "key-12345678" };

beforeAll(() => {
  prisma = createPrisma(TEST_DATABASE_URL);
  store = new IdempotencyStore(prisma, clock);
});

beforeEach(async () => {
  clock.set(new Date("2026-12-18T12:00:00Z"));
  await prisma.idempotencyKey.deleteMany();
});

afterAll(async () => {
  await prisma.idempotencyKey.deleteMany();
  await prisma.$disconnect();
});

describe("IdempotencyStore", () => {
  it("starts a new key, refuses a running duplicate, and replays once completed", async () => {
    expect(await store.begin(id, H1)).toEqual({ kind: "started" });
    await expect(store.begin(id, H1)).rejects.toMatchObject({ code: "REQUEST_IN_PROGRESS", status: 409 });
    await prisma.$transaction((tx) => store.complete(id, { status: 201, body: { order: { orderNumber: "ORD-23456789" } } }, tx));
    expect(await store.begin(id, H1)).toEqual({ kind: "replay", status: 201, body: { order: { orderNumber: "ORD-23456789" } } });
  });

  it("refuses the same key with a different request body (422)", async () => {
    await store.begin(id, H1);
    await expect(store.begin(id, H2)).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED", status: 422 });
  });

  it("takes over a key left IN_PROGRESS by a crashed process once it is stale, exactly once", async () => {
    await store.begin(id, H1); // the "crashed" request
    clock.set(new Date(clock.now().getTime() + STALE_AFTER_MS + 1));
    const results = await Promise.allSettled([store.begin(id, H1), store.begin(id, H1), store.begin(id, H1)]);
    const started = results.filter((r) => r.status === "fulfilled" && r.value.kind === "started");
    expect(started).toHaveLength(1);
    for (const r of results.filter((x) => x.status === "rejected")) {
      expect((r as PromiseRejectedResult).reason).toMatchObject({ code: "REQUEST_IN_PROGRESS" });
    }
  });

  it("abandon frees a running key for a retry but never deletes a completed one", async () => {
    await store.begin(id, H1);
    await store.abandon(id);
    expect(await store.begin(id, H1)).toEqual({ kind: "started" });
    await prisma.$transaction((tx) => store.complete(id, { status: 201, body: { ok: true } }, tx));
    await store.abandon(id);
    expect(await store.begin(id, H1)).toMatchObject({ kind: "replay", status: 201 });
  });

  it("a rolled-back business transaction leaves the key IN_PROGRESS (so abandon can free it)", async () => {
    await store.begin(id, H1);
    await expect(
      prisma.$transaction(async (tx) => {
        await store.complete(id, { status: 201, body: {} }, tx);
        throw new Error("business write failed");
      }),
    ).rejects.toThrow("business write failed");
    const row = await prisma.idempotencyKey.findUniqueOrThrow({ where: { scope_route_key: id } });
    expect(row.status).toBe("IN_PROGRESS");
  });
});
