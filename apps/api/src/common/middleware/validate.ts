import type { Request, RequestHandler } from "express";
import type { z, ZodType } from "zod";
import { ValidationError, type ValidationIssue } from "../errors/index.js";

export type RequestSchemas = {
  body?: ZodType;
  query?: ZodType;
  params?: ZodType;
};

/** The parsed (and type-coerced) request parts for the given schemas. */
export type Validated<S extends RequestSchemas> = {
  [K in keyof S]: S[K] extends ZodType ? z.output<S[K]> : never;
};

const VALIDATED = Symbol("validated");
type RequestWithValidated = Request & { [VALIDATED]?: unknown };

/**
 * Validates body, query and route params against Zod schemas BEFORE the
 * controller runs. On failure: 400 VALIDATION_FAILED listing every problem.
 *
 * Parsed values are stored on the request (Express 5's req.query is
 * read-only, so the originals are not overwritten); read them with
 * `getValidated(req, schemas)`, which is fully typed.
 * Unknown body fields are rejected when the schema uses z.strictObject.
 */
export function validate(schemas: RequestSchemas): RequestHandler {
  return (req, _res, next) => {
    const issues: ValidationIssue[] = [];
    const parsed: Record<string, unknown> = {};

    for (const location of ["params", "query", "body"] as const) {
      const schema = schemas[location];
      if (!schema) continue;
      const result = schema.safeParse(req[location]);
      if (result.success) {
        parsed[location] = result.data;
      } else {
        for (const issue of result.error.issues) {
          issues.push({ location, path: issue.path.map(String).join("."), message: issue.message });
        }
      }
    }

    if (issues.length > 0) {
      next(new ValidationError(issues));
      return;
    }
    (req as RequestWithValidated)[VALIDATED] = parsed;
    next();
  };
}

export function getValidated<S extends RequestSchemas>(req: Request, _schemas: S): Validated<S> {
  const value = (req as RequestWithValidated)[VALIDATED];
  if (value === undefined) {
    throw new Error("getValidated() called on a route without the validate() middleware");
  }
  return value as Validated<S>;
}
