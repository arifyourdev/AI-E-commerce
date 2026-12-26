import { randomUUID } from "node:crypto";
import type { RequestHandler } from "express";
import { pinoHttp } from "pino-http";
import type { Logger } from "../logger.js";

export const REQUEST_ID_HEADER = "x-request-id";

/** Accept an incoming request ID only if it is short and harmless (it is logged and echoed). */
const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * Assigns every request an ID (reusing a safe X-Request-Id from nginx or an
 * upstream service, so one ID follows a request across services), echoes it
 * in the response, attaches a child logger as `req.log`, and logs one line
 * per completed request.
 */
export function requestLogger(logger: Logger): RequestHandler {
  return pinoHttp({
    logger,
    genReqId: (req, res) => {
      const incoming = req.headers[REQUEST_ID_HEADER];
      const id = typeof incoming === "string" && SAFE_REQUEST_ID.test(incoming) ? incoming : randomUUID();
      res.setHeader(REQUEST_ID_HEADER, id);
      return id;
    },
    customLogLevel: (_req, res, err) => {
      if (err || res.statusCode >= 500) return "error";
      if (res.statusCode >= 400) return "warn";
      return "info";
    },
    // Health probes run every few seconds; logging them only adds noise.
    autoLogging: { ignore: (req) => req.url === "/health" || req.url === "/ready" },
    // Log only what is useful; headers (with cookies/tokens) are left out.
    serializers: {
      req: (req: { id: unknown; method: string; url: string }) => ({ id: req.id, method: req.method, url: req.url }),
      res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
    },
  });
}
