import type { RequestHandler, Router } from "express";
import { pino } from "pino";
import { createApp, type AppDeps } from "../../src/app.js";
import type { Logger } from "../../src/common/logger.js";

/** A logger that discards everything (keeps test output readable). */
export const silentLogger: Logger = pino({ level: "silent" });

const passThrough: RequestHandler = (_req, _res, next) => next();

/**
 * Builds the real Express app with fake dependencies, for tests that do not
 * need Postgres or Redis.
 */
export function createTestApp(overrides: Partial<AppDeps> & { routers?: Array<{ path: string; router: Router }> } = {}) {
  return createApp({
    logger: silentLogger,
    trustProxy: 0,
    globalRateLimiter: passThrough,
    health: { checkDatabase: async () => {}, checkRedis: async () => {} },
    apiRouters: overrides.routers ?? [],
    ...overrides,
  });
}
