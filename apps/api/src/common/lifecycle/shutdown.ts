import type { Logger } from "../logger.js";

/**
 * Runs `shutdown` once on SIGTERM/SIGINT, and exits non-zero after an
 * unhandled error. A crashed process may hold inconsistent in-memory state,
 * so it stops accepting work and lets the orchestrator restart it.
 * If shutdown takes longer than `timeoutMs`, the process is forced to exit.
 */
export function installShutdownHandlers(logger: Logger, timeoutMs: number, shutdown: () => Promise<void>): void {
  let shuttingDown = false;

  const stop = (reason: string, exitCode: number) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ reason }, "shutting down");
    const force = setTimeout(() => {
      logger.error("shutdown timed out; forcing exit");
      process.exit(exitCode || 1);
    }, timeoutMs);
    force.unref();
    shutdown()
      .catch((err: unknown) => logger.error({ err }, "error during shutdown"))
      .finally(() => {
        clearTimeout(force);
        process.exit(exitCode);
      });
  };

  process.on("SIGTERM", () => stop("SIGTERM", 0));
  process.on("SIGINT", () => stop("SIGINT", 0));
  process.on("unhandledRejection", (err) => {
    logger.fatal({ err }, "unhandled promise rejection");
    stop("unhandledRejection", 1);
  });
  process.on("uncaughtException", (err) => {
    logger.fatal({ err }, "uncaught exception");
    stop("uncaughtException", 1);
  });
}
