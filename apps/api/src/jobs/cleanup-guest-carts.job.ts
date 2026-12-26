import type { Job } from "../common/jobs/job-runner.js";
import type { Logger } from "../common/logger.js";
import type { Clock } from "../common/time/clock.js";
import type { CartRepository } from "../modules/cart/index.js";

const BATCH_SIZE = 1_000;
/** CART-5; matches the cart_token cookie lifetime, which is renewed on every cart write. */
export const GUEST_CART_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export async function deleteAbandonedGuestCarts(carts: CartRepository, now: Date, signal?: AbortSignal): Promise<number> {
  const cutoff = new Date(now.getTime() - GUEST_CART_TTL_MS);
  let total = 0;
  for (;;) {
    if (signal?.aborted) break;
    const deleted = await carts.deleteAbandonedGuestCarts(cutoff, BATCH_SIZE);
    total += deleted;
    if (deleted < BATCH_SIZE) break;
  }
  return total;
}

export function cleanupGuestCartsJob(carts: CartRepository, clock: Clock, logger: Logger): Job {
  return {
    name: "cleanup-guest-carts",
    intervalMs: 24 * 60 * 60 * 1000, // daily
    run: async (signal) => {
      const deleted = await deleteAbandonedGuestCarts(carts, clock.now(), signal);
      if (deleted > 0) logger.info({ deleted }, "abandoned guest carts deleted");
    },
  };
}
