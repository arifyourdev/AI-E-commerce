import { Router } from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { requireSameOrigin } from "../../src/common/middleware/index.js";
import { FakeClock } from "../../src/common/time/clock.js";
import {
  AccessTokenService,
  authenticate,
  currentUser,
  loadJwtKeys,
  optionalAuthenticate,
  requireRole,
} from "../../src/modules/auth/index.js";
import { createTestApp } from "../support/fakes.js";
import { testKeys } from "../support/test-keys.js";

const clock = new FakeClock(new Date("2026-12-18T12:00:00Z"));
const tokens = new AccessTokenService(
  loadJwtKeys(testKeys.privateBase64, testKeys.publicBase64),
  { issuer: "shop-api", audience: "shop", ttlSeconds: 900 },
  clock,
);
const customer = { id: "0193f1e2-0000-7000-8000-000000000001", role: "CUSTOMER" as const };
const admin = { id: "0193f1e2-0000-7000-8000-000000000002", role: "ADMIN" as const };

const router = Router();
router.get("/private", authenticate(tokens), (req, res) => res.json({ user: currentUser(req) }));
router.get("/optional", optionalAuthenticate(tokens), (req, res) => res.json({ user: req.user ?? null }));
router.get("/admin", authenticate(tokens), requireRole("ADMIN"), (_req, res) => res.json({ ok: true }));
router.post("/cookie-action", requireSameOrigin(["https://shop.example.com"]), (_req, res) => res.json({ ok: true }));
const app = createTestApp({ routers: [{ path: "/", router }] });

const bearer = async (u: typeof customer | typeof admin) => `Bearer ${await tokens.sign(u)}`;

describe("authenticate", () => {
  it("sets req.user from a valid bearer token", async () => {
    const res = await request(app).get("/api/v1/private").set("Authorization", await bearer(customer));
    expect(res.status).toBe(200);
    expect(res.body.user).toEqual(customer);
  });

  it("accepts the scheme in any case", async () => {
    const token = await tokens.sign(customer);
    expect((await request(app).get("/api/v1/private").set("Authorization", `bearer ${token}`)).status).toBe(200);
  });

  it.each([
    ["no header", undefined],
    ["wrong scheme", "Basic dXNlcjpwYXNz"],
    ["empty token", "Bearer "],
  ])("returns 401 UNAUTHORIZED for %s", async (_label, header) => {
    const req = request(app).get("/api/v1/private");
    if (header) req.set("Authorization", header);
    const res = await req;
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHORIZED");
  });

  it("returns 401 INVALID_TOKEN for a bad token", async () => {
    const res = await request(app).get("/api/v1/private").set("Authorization", "Bearer abc.def.ghi");
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("INVALID_TOKEN");
  });

  it("returns 401 TOKEN_EXPIRED for an expired token", async () => {
    const expiring = new AccessTokenService(
      loadJwtKeys(testKeys.privateBase64, testKeys.publicBase64),
      { issuer: "shop-api", audience: "shop", ttlSeconds: 60 },
      new FakeClock(new Date("2026-12-18T11:00:00Z")), // signed an hour ago
    );
    const res = await request(app)
      .get("/api/v1/private")
      .set("Authorization", `Bearer ${await expiring.sign(customer)}`);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("TOKEN_EXPIRED");
  });
});

describe("optionalAuthenticate", () => {
  it("lets guests through without a user", async () => {
    const res = await request(app).get("/api/v1/optional");
    expect(res.status).toBe(200);
    expect(res.body.user).toBeNull();
  });

  it("sets the user when a valid token is sent", async () => {
    const res = await request(app).get("/api/v1/optional").set("Authorization", await bearer(customer));
    expect(res.body.user).toEqual(customer);
  });

  it("still rejects a token that is present but invalid", async () => {
    const res = await request(app).get("/api/v1/optional").set("Authorization", "Bearer broken");
    expect(res.status).toBe(401);
  });
});

describe("requireRole", () => {
  it("returns 403 FORBIDDEN for the wrong role", async () => {
    const res = await request(app).get("/api/v1/admin").set("Authorization", await bearer(customer));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("FORBIDDEN");
  });

  it("allows the right role", async () => {
    const res = await request(app).get("/api/v1/admin").set("Authorization", await bearer(admin));
    expect(res.status).toBe(200);
  });
});

describe("requireSameOrigin (CSRF)", () => {
  it("rejects a request without X-Requested-With", async () => {
    const res = await request(app).post("/api/v1/cookie-action");
    expect(res.status).toBe(403);
    expect(res.body.error.message).toMatch(/X-Requested-With/);
  });

  it("rejects a foreign Origin", async () => {
    const res = await request(app)
      .post("/api/v1/cookie-action")
      .set("X-Requested-With", "fetch")
      .set("Origin", "https://evil.example");
    expect(res.status).toBe(403);
  });

  it("allows the shop's own origin, and non-browser clients without Origin", async () => {
    const own = await request(app)
      .post("/api/v1/cookie-action")
      .set("X-Requested-With", "fetch")
      .set("Origin", "https://shop.example.com");
    expect(own.status).toBe(200);
    expect((await request(app).post("/api/v1/cookie-action").set("X-Requested-With", "fetch")).status).toBe(200);
  });
});
