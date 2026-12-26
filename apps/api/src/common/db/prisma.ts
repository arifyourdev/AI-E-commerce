import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "../../generated/prisma/client.js";

export { Prisma, PrismaClient };

/** A Prisma client or an interactive-transaction client; repositories accept either. */
export type Db = PrismaClient | Prisma.TransactionClient;

/**
 * Creates the Prisma client using the node-postgres driver adapter (Prisma 7).
 * One client per process: it holds a connection pool.
 */
export function createPrisma(databaseUrl: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg(databaseUrl) });
}

/**
 * Runs `fn` in one database transaction (commit on success, rollback on
 * throw). Services depend on this function type, not on Prisma, and pass
 * the `tx` handle to repository methods.
 */
export type TransactionRunner = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) => Promise<T>;

export function createTransactionRunner(prisma: PrismaClient): TransactionRunner {
  return (fn) => prisma.$transaction(fn);
}

/** Prisma error codes the API translates into HTTP responses. */
export const PrismaErrorCode = {
  UniqueViolation: "P2002",
  ForeignKeyViolation: "P2003",
  RecordNotFound: "P2025",
} as const;

export function isPrismaKnownError(err: unknown): err is Prisma.PrismaClientKnownRequestError {
  return err instanceof Prisma.PrismaClientKnownRequestError;
}

/**
 * For a unique-constraint violation (P2002), the name of the violated index,
 * e.g. "products_slug_key"; otherwise undefined. Lets repositories turn a
 * race-proof database check into a precise error code (SLUG_TAKEN, SKU_TAKEN).
 *
 * Prisma 7 with a driver adapter reports it at
 * meta.driverAdapterError.cause.constraint.index (checked against
 * PostgreSQL 16 + @prisma/adapter-pg 7.10); meta.target is the older form.
 */
export function uniqueViolationIndex(err: unknown): string | undefined {
  if (!isPrismaKnownError(err) || err.code !== PrismaErrorCode.UniqueViolation) return undefined;
  const meta = err.meta as
    | { target?: unknown; driverAdapterError?: { cause?: { constraint?: { index?: unknown } } } }
    | undefined;
  const index = meta?.driverAdapterError?.cause?.constraint?.index;
  if (typeof index === "string") return index;
  return typeof meta?.target === "string" ? meta.target : undefined;
}
