import { Router } from "express";

export type HealthCheck = () => Promise<void>;

export type HealthDeps = {
  /** Must pass, or the instance is not ready (503). */
  checkDatabase: HealthCheck;
  /** If it fails the instance still serves (cache and rate limits fall back), reported as "degraded". */
  checkRedis: HealthCheck;
  /** Max time per check. */
  timeoutMs?: number;
};

type CheckResult = "up" | "down";

async function run(check: HealthCheck, timeoutMs: number): Promise<CheckResult> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      check(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("health check timed out")), timeoutMs);
      }),
    ]);
    return "up";
  } catch {
    return "down";
  } finally {
    clearTimeout(timer);
  }
}

/**
 * GET /health  liveness: the process is running (no dependencies checked, so a
 *              database outage does not make the orchestrator restart every API instance).
 * GET /ready   readiness: may this instance receive traffic?
 *              database down → 503 "not_ready"; Redis down → 200 "degraded".
 */
export function healthRouter(deps: HealthDeps): Router {
  const router = Router();
  const timeoutMs = deps.timeoutMs ?? 1_000;

  router.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  router.get("/ready", async (_req, res) => {
    const [database, redis] = await Promise.all([run(deps.checkDatabase, timeoutMs), run(deps.checkRedis, timeoutMs)]);
    const status = database === "down" ? "not_ready" : redis === "down" ? "degraded" : "ready";
    res.status(database === "down" ? 503 : 200).json({ status, checks: { database, redis } });
  });

  return router;
}
