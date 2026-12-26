import express, { Router, type RequestHandler } from "express";
import { BadRequestError } from "../../common/errors/index.js";
import { createRateLimiter, type RateLimiterDeps } from "../../common/middleware/index.js";
import { authenticate, requireRole, type AccessTokenService } from "../auth/index.js";
import type { ImageStore } from "./image-store.js";

export type UploadsRouterDeps = {
  store: ImageStore;
  accessTokens: AccessTokenService;
  rateLimiterDeps: RateLimiterDeps;
  /** Largest accepted file, in bytes. */
  maxBytes: number;
  limits: { max: number; windowMs: number };
};

/**
 * Admin image upload, mounted at /api/v1/admin/uploads (OUTSIDE the general
 * /api/v1 router: it reads a raw body instead of JSON and has its own rate
 * limit, so a bulk import of a few hundred images does not use up the
 * admin's general request budget).
 *
 *   POST /images?name=<original file name>
 *     body: the image bytes (Content-Type image/* or application/octet-stream)
 *     201 { image: { url, fileName, bytes, mime } }
 */
export function createUploadsRouter(deps: UploadsRouterDeps): Router {
  const router = Router();
  router.use(
    createRateLimiter({ name: "uploads", limit: deps.limits.max, windowMs: deps.limits.windowMs, failClosed: false }, deps.rateLimiterDeps),
    authenticate(deps.accessTokens),
    requireRole("ADMIN"),
    (_req, res, next) => {
      res.set("Cache-Control", "no-store");
      next();
    },
  );

  const upload: RequestHandler = async (req, res) => {
    const body: unknown = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      throw new BadRequestError("IMAGE_REQUIRED", "Send the image file as the request body.");
    }
    const name = typeof req.query.name === "string" ? req.query.name.slice(0, 200) : "";
    res.status(201).json({ image: await deps.store.save(body, name) });
  };

  router.post(
    "/images",
    express.raw({ type: (req) => /^(image\/|application\/octet-stream)/i.test(req.headers["content-type"] ?? ""), limit: deps.maxBytes }),
    upload,
  );
  return router;
}
