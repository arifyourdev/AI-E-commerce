import type { Job } from "../common/jobs/job-runner.js";
import type { Logger } from "../common/logger.js";
import type { Clock } from "../common/time/clock.js";
import type { RefreshTokenRepository } from "../modules/auth/index.js";

const BATCH_SIZE = 1_000;
/**
 * Expired tokens are kept one extra day: a revoked-but-unexpired token must
 * stay in the table so its reuse can be detected; an expired one is useless.
 */
const KEEP_AFTER_EXPIRY_MS = 24 * 60 * 60 * 1000;

export async function deleteExpiredRefreshTokens(tokens: RefreshTokenRepository, now: Date, signal?: AbortSignal): Promise<number> {
  const cutoff = new Date(now.getTime() - KEEP_AFTER_EXPIRY_MS);
  let total = 0;
  for (;;) {
    if (signal?.aborted) break;
    const deleted = await tokens.deleteExpired(cutoff, BATCH_SIZE);
    total += deleted;
    if (deleted < BATCH_SIZE) break;
  }
  return total;
}

export function cleanupRefreshTokensJob(tokens: RefreshTokenRepository, clock: Clock, logger: Logger): Job {
  return {
    name: "cleanup-refresh-tokens",
    intervalMs: 6 * 60 * 60 * 1000, // every 6 hours
    run: async (signal) => {
      const deleted = await deleteExpiredRefreshTokens(tokens, clock.now(), signal);
      if (deleted > 0) logger.info({ deleted }, "expired refresh tokens deleted");
    },
  };
}
