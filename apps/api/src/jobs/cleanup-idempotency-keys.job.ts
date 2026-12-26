import type { Job } from "../common/jobs/job-runner.js";
import type { Logger } from "../common/logger.js";
import type { PrismaClient } from "../common/db/prisma.js";

export const IDEMPOTENCY_KEY_TTL_HOURS = 24;
const BATCH_SIZE = 1_000;

/**
 * Deletes idempotency keys older than 24 hours, in batches, so one run never
 * holds locks on a large number of rows. SKIP LOCKED lets several workers run
 * this job at the same time without blocking each other.
 * Returns the number of rows deleted (for tests and logging).
 */
export async function deleteExpiredIdempotencyKeys(
  prisma: PrismaClient,
  signal?: AbortSignal,
  now: Date = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - IDEMPOTENCY_KEY_TTL_HOURS * 60 * 60 * 1000);
  let total = 0;
  for (;;) {
    if (signal?.aborted) break;
    const deleted = await prisma.$executeRaw`
      DELETE FROM idempotency_keys
      WHERE (scope, route, key) IN (
        SELECT scope, route, key FROM idempotency_keys
        WHERE created_at < ${cutoff}
        LIMIT ${BATCH_SIZE}
        FOR UPDATE SKIP LOCKED
      )`;
    total += deleted;
    if (deleted < BATCH_SIZE) break;
  }
  return total;
}

export function cleanupIdempotencyKeysJob(prisma: PrismaClient, logger: Logger): Job {
  return {
    name: "cleanup-idempotency-keys",
    intervalMs: 60 * 60 * 1000, // hourly
    run: async (signal) => {
      const deleted = await deleteExpiredIdempotencyKeys(prisma, signal);
      if (deleted > 0) logger.info({ deleted }, "expired idempotency keys deleted");
    },
  };
}
