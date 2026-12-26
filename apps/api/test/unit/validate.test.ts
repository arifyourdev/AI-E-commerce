import { Router } from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { getValidated, validate } from "../../src/common/middleware/index.js";
import { createTestApp } from "../support/fakes.js";

const schemas = {
  params: z.object({ id: z.uuid() }),
  query: z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) }),
  body: z.strictObject({ name: z.string().min(1).max(50), qty: z.number().int().positive() }),
};

const router = Router();
router.post("/items/:id", validate(schemas), (req, res) => {
  const { params, query, body } = getValidated(req, schemas);
  // Types come from the schemas: query.limit is a number, body.qty a number.
  res.json({ id: params.id, limit: query.limit + 0, name: body.name, qty: body.qty });
});
const app = createTestApp({ routers: [{ path: "/v", router }] });

const id = "0193d0c4-8f2a-7c3e-9a1b-2c3d4e5f6a7b";

describe("validate middleware", () => {
  it("passes parsed, coerced values to the handler", async () => {
    const res = await request(app).post(`/api/v1/v/items/${id}?limit=5`).send({ name: "Mug", qty: 2 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id, limit: 5, name: "Mug", qty: 2 });
  });

  it("applies defaults", async () => {
    const res = await request(app).post(`/api/v1/v/items/${id}`).send({ name: "Mug", qty: 2 });
    expect(res.body.limit).toBe(20);
  });

  it("reports every problem with its location and path", async () => {
    const res = await request(app).post("/api/v1/v/items/not-a-uuid?limit=500").send({ name: "", qty: -1 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_FAILED");
    const where = res.body.error.details.map((d: { location: string; path: string }) => `${d.location}:${d.path}`);
    expect(where).toEqual(expect.arrayContaining(["params:id", "query:limit", "body:name", "body:qty"]));
  });

  it("rejects unknown body fields (mass-assignment protection)", async () => {
    const res = await request(app).post(`/api/v1/v/items/${id}`).send({ name: "Mug", qty: 1, role: "ADMIN" });
    expect(res.status).toBe(400);
    expect(res.body.error.details[0]).toMatchObject({ location: "body" });
  });
});
