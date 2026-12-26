/**
 * Base class for every error the API reports on purpose ("operational" errors).
 * The error middleware turns it into the standard JSON error response using
 * `status`, `code`, `message` and `details`. Anything that is NOT an AppError
 * is treated as a bug: logged in full and reported as a generic 500.
 */
export class AppError extends Error {
  constructor(
    /** HTTP status code. */
    readonly status: number,
    /** Stable, machine-readable code, e.g. "INSUFFICIENT_STOCK". Clients branch on this. */
    readonly code: string,
    /** Human-readable message. Safe to show to the client. */
    message: string,
    /** Optional structured data, e.g. validation issues. Safe to show to the client. */
    readonly details?: unknown,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = new.target.name;
  }
}

export class BadRequestError extends AppError {
  constructor(code: string, message: string, details?: unknown) {
    super(400, code, message, details);
  }
}

export class ValidationError extends AppError {
  constructor(details: ValidationIssue[], message = "The request is invalid.") {
    super(400, "VALIDATION_FAILED", message, details);
  }
}

export type ValidationIssue = {
  /** Where the problem is: "body", "query" or "params", then the field path. */
  location: "body" | "query" | "params";
  path: string;
  message: string;
};

export class UnauthorizedError extends AppError {
  constructor(code = "UNAUTHORIZED", message = "Authentication is required.") {
    super(401, code, message);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = "You do not have permission to do this.") {
    super(403, "FORBIDDEN", message);
  }
}

export class NotFoundError extends AppError {
  /** @param entity e.g. "Product" → code "PRODUCT_NOT_FOUND" */
  constructor(entity: string, message = `${entity} not found.`) {
    super(404, `${entity.toUpperCase().replace(/\s+/g, "_")}_NOT_FOUND`, message);
  }
}

export class ConflictError extends AppError {
  constructor(code: string, message: string, details?: unknown) {
    super(409, code, message, details);
  }
}

export class UnprocessableError extends AppError {
  constructor(code: string, message: string, details?: unknown) {
    super(422, code, message, details);
  }
}

export class RateLimitedError extends AppError {
  constructor(readonly retryAfterSeconds: number) {
    super(429, "RATE_LIMITED", "Too many requests. Please try again later.", { retryAfterSeconds });
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(code = "SERVICE_UNAVAILABLE", message = "The service is temporarily unavailable.") {
    super(503, code, message);
  }
}
