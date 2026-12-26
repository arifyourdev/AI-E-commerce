import { Router } from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Prisma } from "../../src/common/db/prisma.js";
import {
  AppError,
  ConflictError,
  NotFoundError,
  RateLimitedError,
} from "../../src/common/errors/index.js";
import { mapError } from "../../src/common/middleware/index.js";
import { createTestApp } from "../support/fakes.js";

function prismaError(code: string) {
  return new Prisma.PrismaClientKnownRequestError("db error", { code, clientVersion: "test" });
}

describe("mapError", () => {
  it("passes AppError fields through", () => {
    expect(mapError(new ConflictError("EMAIL_TAKEN", "Email taken", { field: "email" }))).toEqual({
      status: 409,
      code: "EMAIL_TAKEN",
      message: "Email taken",
      details: { field: "email" },
    });
  });

  it("derives NOT_FOUND codes from the entity name", () => {
    expect(mapError(new NotFoundError("Product")).code).toBe("PRODUCT_NOT_FOUND");
  });

  it("maps Prisma unique violations to 409 without leaking column names", () => {
    const mapped = mapError(prismaError("P2002"));
    expect(mapped).toMatchObject({ status: 409, code: "ALREADY_EXISTS" });
    expect(mapped.details).toBeUndefined();
  });

  it("maps Prisma record-not-found to 404 and FK violations to 409", () => {
    expect(mapError(prismaError("P2025")).status).toBe(404);
    expect(mapError(prismaError("P2003")).code).toBe("RELATED_RECORD_CONFLICT");
  });

  it("maps a ZodError thrown inside a service to 400", () => {
    const result = z.object({ qty: z.number() }).safeParse({ qty: "x" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(mapError(result.error)).toMatchObject({ status: 400, code: "VALIDATION_FAILED" });
    }
  });

  it("hides unknown errors behind a generic 500", () => {
    expect(mapError(new Error("password=hunter2 in SQL"))).toEqual({
      status: 500,
      code: "INTERNAL_ERROR",
      message: "An unexpected error occurred.",
    });
    expect(mapError("a thrown string").code).toBe("INTERNAL_ERROR");
  });
});

describe("error middleware (HTTP)", () => {
  const router = Router();
  router.get("/app-error", () => {
    throw new AppError(418, "TEAPOT", "I am a teapot", { short: true });
  });
  router.get("/async-crash", async () => {
    await Promise.resolve();
    throw new Error("secret internal detail");
  });
  router.get("/limited", () => {
    throw new RateLimitedError(42);
  });
  router.post("/echo", (req, res) => {
    res.json(req.body);
  });
  const app = createTestApp({ routers: [{ path: "/t", router }] });

  it("returns the standard error body with the request ID", async () => {
    const res = await request(app).get("/api/v1/t/app-error").set("X-Request-Id", "req-1");
    expect(res.status).toBe(418);
    expect(res.body).toEqual({
      error: { code: "TEAPOT", message: "I am a teapot", details: { short: true }, requestId: "req-1" },
    });
  });

  it("catches rejected promises from async handlers (Express 5) and hides the message", async () => {
    const res = await request(app).get("/api/v1/t/async-crash");
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe("INTERNAL_ERROR");
    expect(JSON.stringify(res.body)).not.toContain("secret internal detail");
    expect(res.body.error.requestId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("sets Retry-After on 429", async () => {
    const res = await request(app).get("/api/v1/t/limited");
    expect(res.status).toBe(429);
    expect(res.headers["retry-after"]).toBe("42");
  });

  it("rejects malformed JSON with INVALID_JSON", async () => {
    const res = await request(app).post("/api/v1/t/echo").set("content-type", "application/json").send("{bad");
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_JSON");
  });

  it("rejects bodies over 100 kB with PAYLOAD_TOO_LARGE", async () => {
    const res = await request(app)
      .post("/api/v1/t/echo")
      .send({ blob: "x".repeat(101 * 1024) });
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe("PAYLOAD_TOO_LARGE");
  });

  it("returns ROUTE_NOT_FOUND for unknown routes", async () => {
    const res = await request(app).get("/api/v1/does-not-exist");
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("ROUTE_NOT_FOUND");
  });
});
