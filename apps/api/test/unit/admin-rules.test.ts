import { describe, expect, it, vi } from "vitest";
import type { CachePort } from "../../src/common/cache/cache.js";
import type { Db, TransactionRunner } from "../../src/common/db/prisma.js";
import { FakeClock } from "../../src/common/time/clock.js";
import { changeRoleSchema, listUsersSchema, topProductsSchema } from "../../src/modules/admin/admin.schemas.js";
import {
  DashboardService,
  UsersAdminService,
  type AuditEntry,
  type DashboardRepository,
} from "../../src/modules/admin/index.js";
import type { Role, UserRecord } from "../../src/modules/users/index.js";
import { silentLogger } from "../support/fakes.js";

/** A cache that never holds anything, so every call runs the loader. */
const noCache: CachePort = {
  get: async () => undefined,
  set: async () => {},
  del: async () => {},
  getOrSet: (_k, _t, load) => load(),
  incr: async () => undefined,
  setIfAbsent: async () => false,
};

/** Like noCache, but records each getOrSet key and TTL. */
function recordingCache() {
  const calls: Array<[string, number]> = [];
  const cache: CachePort = { ...noCache, getOrSet: (key, ttl, load) => { calls.push([key, ttl]); return load(); } };
  return { cache, calls };
}

const NOW = new Date("2026-06-15T12:00:00Z");
const win = (orderCount: number, revenueCents: number) => ({ orderCount, revenueCents });

function dashboardRepo(over: Partial<DashboardRepository> = {}): DashboardRepository {
  return {
    revenue: async () => ({ today: win(1, 1000), last7Days: win(2, 3000), last30Days: win(3, 10000) }),
    countByStatus: async () => [{ status: "PAID", count: 2 }, { status: "CANCELLED", count: 1 }],
    countNeedsReview: async () => 4,
    topProducts: async () => [],
    ...over,
  };
}

describe("DashboardService (ADM-1, ADM-2)", () => {
  const make = (repo: DashboardRepository, cache: CachePort = noCache) =>
    new DashboardService({ dashboard: repo, lowStock: { countLowStock: async () => 7 }, cache, clock: new FakeClock(NOW), timezone: "America/New_York" });

  it("fills every order status (missing ones are 0) and rounds the average order value over 30 days", async () => {
    const kpis = await make(dashboardRepo()).kpis();
    expect(kpis.ordersByStatus).toEqual({
      PENDING_PAYMENT: 0, CAPTURING: 0, PAID: 2, FULFILLED: 0, DELIVERED: 0, CANCELLED: 1, EXPIRED: 0, REFUNDED: 0,
    });
    expect(kpis.averageOrderValueCents).toBe(3333); // 10000 / 3
    expect(kpis).toMatchObject({ needsReviewCount: 4, lowStockCount: 7, timezone: "America/New_York", generatedAt: NOW.toISOString() });
  });

  it("reports a null average (not 0 or NaN) when there were no sales", async () => {
    const repo = dashboardRepo({ revenue: async () => ({ today: win(0, 0), last7Days: win(0, 0), last30Days: win(0, 0) }) });
    expect((await make(repo).kpis()).averageOrderValueCents).toBeNull();
  });

  it("passes the store time zone and clock to the revenue query, and caches under a fixed key for 60 s", async () => {
    const revenue = vi.fn(dashboardRepo().revenue);
    const { cache, calls } = recordingCache();
    await make(dashboardRepo({ revenue }), cache).kpis();
    expect(revenue).toHaveBeenCalledWith(NOW, "America/New_York");
    expect(calls).toEqual([["admin:kpis:v1", 60]]);
  });

  it("top products: the window is [now - days, now] and the cache key includes days and limit", async () => {
    const topProducts = vi.fn(async () => []);
    const { cache, calls } = recordingCache();
    const res = await make(dashboardRepo({ topProducts }), cache).topProducts(7, 5);
    expect(topProducts).toHaveBeenCalledWith(new Date("2026-06-08T12:00:00Z"), NOW, 5);
    expect(calls).toEqual([["admin:top-products:v1:7:5", 60]]);
    expect(res).toEqual({ generatedAt: NOW.toISOString(), days: 7, items: [] });
  });
});

// --- role changes -----------------------------------------------------------------------

function user(id: string, role: Role): UserRecord {
  return {
    id, email: `${id}@example.com`, name: id, role, passwordHash: "x",
    failedLoginCount: 0, lockedUntil: null, createdAt: NOW,
  };
}

function usersAdmin(rows: UserRecord[]) {
  const byId = new Map(rows.map((u) => [u.id, u]));
  const audit: AuditEntry[] = [];
  const revoked: string[] = [];
  const tx = {} as Db;
  const transaction: TransactionRunner = (fn) => fn(tx as never);
  const service = new UsersAdminService({
    users: {
      findById: async (id) => { const u = byId.get(id); return u ? { ...u } : null; }, // a copy, like a real query
      search: async () => ({ items: [], hasMore: false }),
      lockAdmins: async () => [...byId.values()].filter((u) => u.role === "ADMIN").map((u) => u.id),
      setRole: async (id, role) => { byId.get(id)!.role = role; },
    },
    sessions: { revokeAllForUser: async (id) => { revoked.push(id); return 2; } },
    audit: { record: async (e) => { audit.push(e); } },
    transaction,
    clock: new FakeClock(NOW),
    logger: silentLogger,
  });
  return { service, byId, audit, revoked };
}

describe("UsersAdminService.changeRole (ADM-3)", () => {
  it("promotes a customer, writes an audit entry and leaves their sessions alone", async () => {
    const t = usersAdmin([user("a1", "ADMIN"), user("c1", "CUSTOMER")]);
    const res = await t.service.changeRole("c1", "ADMIN", { id: "a1", ip: "10.0.0.1" });
    expect(res).toMatchObject({ id: "c1", role: "ADMIN" });
    expect(res).not.toHaveProperty("passwordHash");
    expect(t.audit).toEqual([
      { actorUserId: "a1", action: "user.role_change", entityType: "user", entityId: "c1", before: { role: "CUSTOMER" }, after: { role: "ADMIN" }, ip: "10.0.0.1" },
    ]);
    expect(t.revoked).toEqual([]);
  });

  it("demotes an admin when another admin remains, and revokes the demoted user's sessions", async () => {
    const t = usersAdmin([user("a1", "ADMIN"), user("a2", "ADMIN")]);
    await t.service.changeRole("a2", "CUSTOMER", { id: "a1" });
    expect(t.byId.get("a2")!.role).toBe("CUSTOMER");
    expect(t.revoked).toEqual(["a2"]);
    expect(t.audit[0]).toMatchObject({ ip: null, before: { role: "ADMIN" }, after: { role: "CUSTOMER" } });
  });

  it("refuses a change to your own role (409 CANNOT_CHANGE_OWN_ROLE)", async () => {
    const t = usersAdmin([user("a1", "ADMIN"), user("a2", "ADMIN")]);
    await expect(t.service.changeRole("a1", "CUSTOMER", { id: "a1" })).rejects.toMatchObject({ status: 409, code: "CANNOT_CHANGE_OWN_ROLE" });
  });

  it("refuses to demote the last admin (409 LAST_ADMIN) and changes nothing", async () => {
    // Possible only if the actor is no longer an admin in the database (e.g. demoted
    // a moment ago while their access token is still valid).
    const t = usersAdmin([user("a1", "CUSTOMER"), user("a2", "ADMIN")]);
    await expect(t.service.changeRole("a2", "CUSTOMER", { id: "a1" })).rejects.toMatchObject({ status: 409, code: "LAST_ADMIN" });
    expect(t.byId.get("a2")!.role).toBe("ADMIN");
    expect(t.audit).toEqual([]);
  });

  it("is a no-op (no audit, no revoke) when the role is unchanged", async () => {
    const t = usersAdmin([user("a1", "ADMIN"), user("c1", "CUSTOMER")]);
    expect(await t.service.changeRole("c1", "CUSTOMER", { id: "a1" })).toMatchObject({ role: "CUSTOMER" });
    expect(t.audit).toEqual([]);
    expect(t.revoked).toEqual([]);
  });

  it("returns 404 USER_NOT_FOUND for an unknown user", async () => {
    const t = usersAdmin([user("a1", "ADMIN")]);
    await expect(t.service.changeRole("nope", "ADMIN", { id: "a1" })).rejects.toMatchObject({ status: 404, code: "USER_NOT_FOUND" });
  });
});

describe("admin schemas", () => {
  it("top products: defaults to 30 days / 10 items; only 7, 30 or 90 days", () => {
    expect(topProductsSchema.query.parse({})).toEqual({ days: 30, limit: 10 });
    expect(topProductsSchema.query.parse({ days: "7", limit: "50" })).toEqual({ days: 7, limit: 50 });
    expect(topProductsSchema.query.safeParse({ days: "14" }).success).toBe(false);
    expect(topProductsSchema.query.safeParse({ limit: "51" }).success).toBe(false);
  });

  it("user list: trims q, defaults page 1 / limit 50, rejects an unknown role", () => {
    expect(listUsersSchema.query.parse({ q: "  ada " })).toEqual({ q: "ada", page: 1, limit: 50 });
    expect(listUsersSchema.query.safeParse({ role: "ROOT" }).success).toBe(false);
    expect(listUsersSchema.query.safeParse({ q: "x".repeat(101) }).success).toBe(false);
  });

  it("role change: UUID id, strict body with ADMIN or CUSTOMER", () => {
    expect(changeRoleSchema.params.safeParse({ id: "not-a-uuid" }).success).toBe(false);
    expect(changeRoleSchema.body.safeParse({ role: "ADMIN" }).success).toBe(true);
    expect(changeRoleSchema.body.safeParse({ role: "ADMIN", extra: 1 }).success).toBe(false);
    expect(changeRoleSchema.body.safeParse({ role: "OWNER" }).success).toBe(false);
  });
});
