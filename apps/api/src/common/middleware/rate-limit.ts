import type { NextFunction, Request, RequestHandler, Response } from "express";
import { ipKeyGenerator, rateLimit, type RateLimitInfo } from "express-rate-limit";
import type { Redis } from "ioredis";
import { RedisStore, type RedisReply } from "rate-limit-redis";
import { AppError, RateLimitedError, ServiceUnavailableError } from "../errors/index.js";
import type { Logger } from "../logger.js";

export type RateLimitPolicy = {
  /** Unique name; becomes part of the Redis key prefix ("rl:<name>:"). */
  name: string;
  windowMs: number;
  /** Requests allowed per key per window. */
  limit: number;
  /**
   * What to do when Redis is unreachable:
   *  - false (fail open): allow the request, log the error. For general traffic.
   *  - true (fail closed): reject with 503. For login, checkout and chat, where
   *    an unlimited attacker costs more than a short outage.
   */
  failClosed: boolean;
  /**
   * Count only requests that end in an error (status >= 400), e.g. failed
   * logins, so a user who signs in successfully is never limited.
   */
  countOnlyFailures?: boolean;
  /** How to identify the client. Default: client IP (IPv6 grouped by /56). */
  key?: (req: Request) => string;
};

export type RateLimiterDeps = {
  /** Shared Redis client. Omit to use in-process memory (tests and single-instance dev only). */
  redis?: Redis;
  logger: Logger;
};

/**
 * Builds a rate-limiting middleware from a policy. Counters are stored in
 * Redis so that all API instances share one limit per client.
 * When the limit is hit, a RateLimitedError (429, with Retry-After) goes to
 * the error middleware, so the response uses the standard error format.
 */
export function createRateLimiter(policy: RateLimitPolicy, deps: RateLimiterDeps): RequestHandler {
  const redis = deps.redis;
  const limiter = rateLimit({
    windowMs: policy.windowMs,
    limit: policy.limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator: policy.key ?? ((req) => ipKeyGenerator(req.ip ?? "unknown")),
    passOnStoreError: !policy.failClosed,
    skipSuccessfulRequests: policy.countOnlyFailures ?? false,
    logger: {
      error: (err, msg) => deps.logger.error({ err, limiter: policy.name }, msg ?? "rate limiter error"),
      warn: (err, msg) => deps.logger.warn({ err, limiter: policy.name }, msg ?? "rate limiter warning"),
    },
    ...(redis
      ? {
          store: new RedisStore({
            prefix: `rl:${policy.name}:`,
            sendCommand: (command: string, ...args: string[]) =>
              redis.call(command, ...args) as Promise<RedisReply>,
          }),
        }
      : {}),
    handler: (req: Request, _res: Response, next: NextFunction) => {
      next(new RateLimitedError(retryAfterSeconds(req, policy.windowMs)));
    },
  });

  // With failClosed, a store (Redis) error is passed to next(err) by the
  // library. Report it as a 503 with a clear code instead of a generic 500.
  // Our own errors (the 429 from `handler`) pass through unchanged.
  return (req, res, next) =>
    limiter(req, res, (err?: unknown) => {
      if (err === undefined || err === "route" || err === "router" || err instanceof AppError) {
        next(err);
        return;
      }
      deps.logger.error({ err, limiter: policy.name }, "rate limiter store unavailable; rejecting request");
      next(
        new ServiceUnavailableError(
          "RATE_LIMIT_UNAVAILABLE",
          "The service is temporarily unavailable. Please try again shortly.",
        ),
      );
    });
}

function retryAfterSeconds(req: Request, windowMs: number): number {
  const info = (req as Request & { rateLimit?: RateLimitInfo }).rateLimit;
  const resetMs = info?.resetTime ? info.resetTime.getTime() - Date.now() : windowMs;
  return Math.max(1, Math.ceil(resetMs / 1000));
}
