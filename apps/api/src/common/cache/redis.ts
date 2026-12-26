import { Redis } from "ioredis";
import type { Logger } from "../logger.js";

export { Redis };

/**
 * Creates the shared Redis client.
 *
 * - commandTimeout: a slow or hung Redis must not hang API requests; commands
 *   fail after 500 ms and callers fall back (cache) or decide (rate limits).
 * - maxRetriesPerRequest 1 + no offline queue: while Redis is down, commands
 *   fail fast instead of piling up in memory.
 * The client keeps reconnecting in the background (ioredis default).
 */
export function createRedis(url: string, logger: Logger): Redis {
  const redis = new Redis(url, {
    commandTimeout: 500,
    connectTimeout: 2_000,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    lazyConnect: false,
  });
  // Log state changes once per transition, not one line per failed command.
  let healthy = true;
  redis.on("error", (err: Error) => {
    if (healthy) logger.warn({ err }, "redis connection error");
    healthy = false;
  });
  redis.on("ready", () => {
    if (!healthy) logger.info("redis connection restored");
    healthy = true;
  });
  return redis;
}

/**
 * Waits until the client is connected, or until `timeoutMs` passes.
 * Because the offline queue is disabled, commands sent before the connection
 * is ready fail immediately, so processes call this once at startup.
 * Returns false on timeout: the caller starts anyway (Redis is optional for
 * serving; cache and fail-open rate limits degrade gracefully).
 */
export function waitForRedis(redis: Redis, timeoutMs: number): Promise<boolean> {
  if (redis.status === "ready") return Promise.resolve(true);
  return new Promise((resolve) => {
    const onReady = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      redis.off("ready", onReady);
      resolve(false);
    }, timeoutMs);
    redis.once("ready", onReady);
  });
}
