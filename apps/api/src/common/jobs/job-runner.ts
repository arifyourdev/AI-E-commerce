import type { Logger } from "../logger.js";

export type Job = {
  name: string;
  /** Time between the END of one run and the START of the next. */
  intervalMs: number;
  /** Does one batch of work. Must be safe to run on several workers at once (SKIP LOCKED etc.). */
  run: (signal: AbortSignal) => Promise<void>;
};

/**
 * Runs background jobs on fixed intervals (architecture §8).
 *
 * - A job never overlaps itself: the next run is scheduled after the
 *   previous one finishes.
 * - Each start is delayed by a random 0–10% of the interval, so several
 *   workers do not all hit the database at the same moment.
 * - A failing run is logged and retried on the next interval; it never
 *   crashes the worker.
 * - stop() cancels pending runs, signals running ones to stop, and waits for
 *   them to finish.
 */
export class JobRunner {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly running = new Set<Promise<void>>();
  private readonly abort = new AbortController();
  private started = false;

  constructor(
    private readonly jobs: readonly Job[],
    private readonly logger: Logger,
    private readonly random: () => number = Math.random,
  ) {}

  start(): void {
    if (this.started) return;
    this.started = true;
    for (const job of this.jobs) this.schedule(job);
    this.logger.info({ jobs: this.jobs.map((j) => j.name) }, "job runner started");
  }

  async stop(): Promise<void> {
    this.abort.abort();
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    await Promise.allSettled([...this.running]);
    this.logger.info("job runner stopped");
  }

  private schedule(job: Job): void {
    if (this.abort.signal.aborted) return;
    const delay = job.intervalMs + Math.floor(this.random() * job.intervalMs * 0.1);
    this.timers.set(
      job.name,
      setTimeout(() => void this.execute(job), delay),
    );
  }

  private async execute(job: Job): Promise<void> {
    if (this.abort.signal.aborted) return;
    const started = Date.now();
    const run = job.run(this.abort.signal).then(
      () => this.logger.debug({ job: job.name, ms: Date.now() - started }, "job finished"),
      (err: unknown) => this.logger.error({ err, job: job.name }, "job failed; will retry on next interval"),
    );
    this.running.add(run);
    try {
      await run;
    } finally {
      this.running.delete(run);
      this.schedule(job);
    }
  }
}
