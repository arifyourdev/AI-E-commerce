import { createHash } from "node:crypto";
import { isPrismaKnownError, PrismaErrorCode, type Db, type Prisma, type PrismaClient } from "../db/prisma.js";
import { BadRequestError, ConflictError, UnprocessableError } from "../errors/index.js";
import type { Clock } from "../time/clock.js";

/**
 * Idempotency keys stored in Postgres (architecture §7), for requests that
 * must never run twice: checkout (ORD-5) and the payment calls (Module 6).
 *
 *  1. begin(): INSERT the key as IN_PROGRESS.
 *       - new key → the caller runs the handler;
 *       - same key, different body → 422 IDEMPOTENCY_KEY_REUSED;
 *       - same key, still running → 409 REQUEST_IN_PROGRESS (unless it is
 *         stale: the process died mid-request, see STALE_AFTER_MS);
 *       - same key, completed → the stored response is replayed.
 *  2. complete(tx): marks the key COMPLETED with the response, in the SAME
 *     transaction as the business write. Order and key commit together.
 *  3. If the handler fails (any error), abandon() deletes the key: nothing
 *     was written, so the client may retry with the same key, e.g. after
 *     fixing its cart. (A change from the original §7 plan, which stored 4xx
 *     results; see 09-module-5-orders.md.)
 */
export type IdempotencyId = { scope: string; route: string; key: string };
export type StoredResponse = { status: number; body: unknown };
export type IdempotencyBegin = { kind: "started" } | ({ kind: "replay" } & StoredResponse);

/** An IN_PROGRESS key older than this is treated as abandoned (crashed process) and taken over. */
export const STALE_AFTER_MS = 60_000;

const KEY_PATTERN = /^[A-Za-z0-9_-]{8,100}$/;

export class IdempotencyKeyReusedError extends UnprocessableError {
  constructor() {
    super("IDEMPOTENCY_KEY_REUSED", "This Idempotency-Key was already used for a different request.");
  }
}

export class RequestInProgressError extends ConflictError {
  constructor() {
    super("REQUEST_IN_PROGRESS", "The same request is still being processed. Retry in a moment.");
  }
}

/** Reads and checks the Idempotency-Key header value (8–100 of A-Z a-z 0-9 _ -; a UUID fits). */
export function parseIdempotencyKey(value: string | undefined): string {
  if (value === undefined || value === "") {
    throw new BadRequestError("IDEMPOTENCY_KEY_REQUIRED", "The Idempotency-Key header is required for this request.");
  }
  if (!KEY_PATTERN.test(value)) {
    throw new BadRequestError("IDEMPOTENCY_KEY_INVALID", "Idempotency-Key must be 8-100 characters of A-Z, a-z, 0-9, _ or -.");
  }
  return value;
}

/** JSON with object keys sorted at every level, so equal bodies hash equally. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

export function requestHash(body: unknown): string {
  return createHash("sha256").update(canonicalJson(body ?? null)).digest("hex");
}

export class IdempotencyStore {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly clock: Clock,
  ) {}

  async begin(id: IdempotencyId, hash: string): Promise<IdempotencyBegin> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await this.prisma.idempotencyKey.create({ data: { ...id, requestHash: hash, createdAt: this.clock.now() } });
        return { kind: "started" };
      } catch (err) {
        if (!isPrismaKnownError(err) || err.code !== PrismaErrorCode.UniqueViolation) throw err;
      }
      const row = await this.prisma.idempotencyKey.findUnique({ where: { scope_route_key: id } });
      if (!row) continue; // deleted between our INSERT and SELECT (the other request failed): try again
      if (row.requestHash !== hash) throw new IdempotencyKeyReusedError();
      if (row.status === "COMPLETED") return { kind: "replay", status: row.responseStatus!, body: row.responseBody };
      if (row.createdAt.getTime() > this.clock.now().getTime() - STALE_AFTER_MS) throw new RequestInProgressError();
      // Stale: take it over, but only if nobody else just did (compare-and-set on created_at).
      const taken = await this.prisma.idempotencyKey.updateMany({
        where: { ...id, status: "IN_PROGRESS", createdAt: row.createdAt },
        data: { createdAt: this.clock.now() },
      });
      if (taken.count === 1) return { kind: "started" };
      throw new RequestInProgressError();
    }
    throw new RequestInProgressError();
  }

  /** Call inside the business transaction, as its last write. */
  async complete(id: IdempotencyId, response: StoredResponse, tx: Db): Promise<void> {
    await tx.idempotencyKey.update({
      where: { scope_route_key: id },
      data: {
        status: "COMPLETED",
        responseStatus: response.status,
        responseBody: response.body as Prisma.InputJsonValue,
        completedAt: this.clock.now(),
      },
    });
  }

  /** The handler failed: forget the key so the client can retry. Never touches a COMPLETED key. */
  async abandon(id: IdempotencyId): Promise<void> {
    await this.prisma.idempotencyKey.deleteMany({ where: { ...id, status: "IN_PROGRESS" } });
  }
}
