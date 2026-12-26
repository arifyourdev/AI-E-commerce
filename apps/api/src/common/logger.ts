import { pino, type Logger } from "pino";
import type { Env } from "../config/env.js";

export type { Logger };

/**
 * Paths that must never be written to logs. pino replaces their values with
 * "[Redacted]". Covers request headers and common secret-bearing body fields.
 */
export const REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  'res.headers["set-cookie"]',
  "*.password",
  "*.passwordHash",
  "*.token",
  "*.accessToken",
  "*.refreshToken",
];

export function createLogger(env: Pick<Env, "LOG_LEVEL" | "NODE_ENV">): Logger {
  return pino({
    level: env.LOG_LEVEL,
    redact: { paths: REDACT_PATHS, censor: "[Redacted]" },
    base: { service: "api" },
    timestamp: pino.stdTimeFunctions.isoTime,
    // Human-readable logs in development only; JSON everywhere else.
    ...(env.NODE_ENV === "development"
      ? { transport: { target: "pino-pretty", options: { translateTime: "SYS:HH:MM:ss.l" } } }
      : {}),
  });
}
