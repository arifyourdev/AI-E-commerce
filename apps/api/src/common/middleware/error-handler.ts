import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError } from "zod";
import { isPrismaKnownError, PrismaErrorCode } from "../db/prisma.js";
import { AppError, RateLimitedError } from "../errors/index.js";
import { errorBody } from "../http/error-body.js";
import type { Logger } from "../logger.js";

type MappedError = {
  status: number;
  code: string;
  message: string;
  details?: unknown;
};

const INTERNAL: MappedError = {
  status: 500,
  code: "INTERNAL_ERROR",
  message: "An unexpected error occurred.",
};

/**
 * Turns any thrown value into a safe HTTP error. Exported for unit tests.
 * Only AppError and a few well-known library errors are reported in detail;
 * everything else becomes a generic 500 so internals never leak.
 */
export function mapError(err: unknown): MappedError {
  if (err instanceof AppError) {
    return { status: err.status, code: err.code, message: err.message, details: err.details };
  }

  if (err instanceof ZodError) {
    // A schema parse inside a service (not the validate middleware).
    return {
      status: 400,
      code: "VALIDATION_FAILED",
      message: "The request is invalid.",
      details: err.issues.map((i) => ({ path: i.path.map(String).join("."), message: i.message })),
    };
  }

  if (isPrismaKnownError(err)) {
    switch (err.code) {
      case PrismaErrorCode.UniqueViolation:
        return { status: 409, code: "ALREADY_EXISTS", message: "A record with these values already exists." };
      case PrismaErrorCode.RecordNotFound:
        return { status: 404, code: "NOT_FOUND", message: "The requested record was not found." };
      case PrismaErrorCode.ForeignKeyViolation:
        return { status: 409, code: "RELATED_RECORD_CONFLICT", message: "The change conflicts with related records." };
      default:
        return INTERNAL;
    }
  }

  // Errors raised by express.json() (body-parser) carry a `type` and a 4xx status.
  if (isHttpError(err)) {
    switch (err.type) {
      case "entity.parse.failed":
        return { status: 400, code: "INVALID_JSON", message: "The request body is not valid JSON." };
      case "entity.too.large":
        return { status: 413, code: "PAYLOAD_TOO_LARGE", message: "The request body is too large." };
      case "encoding.unsupported":
      case "charset.unsupported":
        return { status: 415, code: "UNSUPPORTED_ENCODING", message: "The request body encoding is not supported." };
      default:
        if (err.status >= 400 && err.status < 500 && err.expose) {
          return { status: err.status, code: "BAD_REQUEST", message: err.message };
        }
    }
  }

  return INTERNAL;
}

type HttpErrorLike = { status: number; expose?: boolean; type?: string; message: string };

function isHttpError(err: unknown): err is HttpErrorLike {
  return err instanceof Error && typeof (err as Partial<HttpErrorLike>).status === "number";
}

/** The last middleware: logs the error and sends the standard error response. */
export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (err, req, res, next) => {
    // If the response already started streaming, Express must close the connection.
    if (res.headersSent) {
      next(err);
      return;
    }
    const mapped = mapError(err);
    const log = req.log ?? logger;
    if (mapped.status >= 500) {
      log.error({ err, code: mapped.code }, "request failed");
    } else {
      log.warn({ code: mapped.code, status: mapped.status }, mapped.message);
    }

    if (err instanceof RateLimitedError) {
      res.setHeader("Retry-After", String(err.retryAfterSeconds));
    }
    res.status(mapped.status).json(errorBody(mapped.code, mapped.message, String(req.id ?? ""), mapped.details));
  };
}

/** Catch-all for unknown routes; placed after all routers. */
export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(new AppError(404, "ROUTE_NOT_FOUND", `No route for ${req.method} ${req.path}.`));
};
