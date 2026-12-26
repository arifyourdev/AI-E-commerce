import express, { type Express, type RequestHandler, type Router } from "express";
import helmet from "helmet";
import { healthRouter, type HealthDeps } from "./common/health/health.routes.js";
import type { Logger } from "./common/logger.js";
import { errorHandler, notFoundHandler, requestLogger } from "./common/middleware/index.js";

export type AppDeps = {
  logger: Logger;
  /** Number of trusted proxy hops (0 = none). Needed for correct client IPs. */
  trustProxy: number;
  health: HealthDeps;
  /** Applied to every /api route. */
  globalRateLimiter: RequestHandler;
  /** Feature module routers, mounted under /api/v1 (added from module 1 on). */
  apiRouters: ReadonlyArray<{ path: string; router: Router }>;
  /**
   * Routers that parse their own (non-JSON) bodies and apply their own rate
   * limits, mounted BEFORE the /api/v1 router; `path` is the full path, e.g.
   * /api/v1/admin/uploads.
   */
  rawRouters?: ReadonlyArray<{ path: string; router: Router }>;
  /** Folders served as static files, e.g. uploaded product images at /uploads. */
  staticDirs?: ReadonlyArray<{ path: string; dir: string }>;
};

/**
 * Builds the Express application. Does not listen on a port, so tests can
 * drive it directly with supertest. All dependencies are passed in.
 */
export function createApp(deps: AppDeps): Express {
  const app = express();

  app.disable("x-powered-by");
  app.set("trust proxy", deps.trustProxy);

  app.use(helmet());
  app.use(requestLogger(deps.logger));

  // Probes are outside /api: not rate limited, no body parsing.
  app.use(healthRouter(deps.health));

  // Uploaded files get a unique name each, so they can be cached for good.
  for (const { path, dir } of deps.staticDirs ?? []) {
    app.use(
      path,
      express.static(dir, {
        index: false,
        dotfiles: "deny",
        redirect: false,
        immutable: true,
        maxAge: "365d",
        fallthrough: true,
      }),
    );
  }
  for (const { path, router } of deps.rawRouters ?? []) app.use(path, router);

  const api = express.Router();
  api.use(deps.globalRateLimiter);
  api.use(express.json({ limit: "100kb" }));
  for (const { path, router } of deps.apiRouters) api.use(path, router);
  app.use("/api/v1", api);

  app.use(notFoundHandler);
  app.use(errorHandler(deps.logger));
  return app;
}
