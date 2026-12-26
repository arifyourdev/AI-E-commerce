import type { Job } from "../common/jobs/job-runner.js";
import type { Logger } from "../common/logger.js";
import type { Clock } from "../common/time/clock.js";
import type { OrderLifecycle, OrderRepository } from "../modules/orders/index.js";

const BATCH_SIZE = 100;

/**
 * ORD-6 / INV-4: expires unpaid orders whose reservation has ended and
 * releases their stock. Each order is its own transaction with a locked,
 * re-checked status, so several workers can run this at once, and an order
 * that is being paid or cancelled at the same moment is never expired by mistake.
 * CAPTURING orders are never touched (architecture §6.2).
 */
export async function expireReservations(
  orders: Pick<OrderRepository, "findExpiredIds">,
  lifecycle: Pick<OrderLifecycle, "expire">,
  clock: Clock,
  signal?: AbortSignal,
): Promise<number> {
  let expired = 0;
  for (;;) {
    if (signal?.aborted) break;
    const ids = await orders.findExpiredIds(clock.now(), BATCH_SIZE);
    for (const id of ids) {
      if (signal?.aborted) break;
      if (await lifecycle.expire(id)) expired += 1;
    }
    if (ids.length < BATCH_SIZE) break;
  }
  return expired;
}

export function expireReservationsJob(orders: OrderRepository, lifecycle: OrderLifecycle, clock: Clock, logger: Logger): Job {
  return {
    name: "expire-reservations",
    intervalMs: 60 * 1000, // every minute (architecture §8)
    run: async (signal) => {
      const expired = await expireReservations(orders, lifecycle, clock, signal);
      if (expired > 0) logger.info({ expired }, "unpaid orders expired, stock released");
    },
  };
}
