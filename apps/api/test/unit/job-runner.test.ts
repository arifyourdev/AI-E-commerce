import { describe, expect, it } from "vitest";
import { JobRunner, type Job } from "../../src/common/jobs/job-runner.js";
import { silentLogger } from "../support/fakes.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("JobRunner", () => {
  it("runs a job repeatedly on its interval", async () => {
    let runs = 0;
    const runner = new JobRunner([{ name: "count", intervalMs: 10, run: async () => void runs++ }], silentLogger, () => 0);
    runner.start();
    await sleep(80);
    await runner.stop();
    expect(runs).toBeGreaterThanOrEqual(3);
  });

  it("never overlaps runs of the same job", async () => {
    let active = 0;
    let maxActive = 0;
    const job: Job = {
      name: "slow",
      intervalMs: 5,
      run: async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        await sleep(30);
        active--;
      },
    };
    const runner = new JobRunner([job], silentLogger, () => 0);
    runner.start();
    await sleep(120);
    await runner.stop();
    expect(maxActive).toBe(1);
  });

  it("keeps running after a failed run", async () => {
    let calls = 0;
    const runner = new JobRunner(
      [
        {
          name: "flaky",
          intervalMs: 10,
          run: async () => {
            calls++;
            if (calls === 1) throw new Error("boom");
          },
        },
      ],
      silentLogger,
      () => 0,
    );
    runner.start();
    await sleep(60);
    await runner.stop();
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it("stop() waits for the in-flight run and signals it to abort", async () => {
    let finished = false;
    let sawAbort = false;
    const runner = new JobRunner(
      [
        {
          name: "long",
          intervalMs: 1,
          run: async (signal) => {
            await sleep(50);
            sawAbort = signal.aborted;
            finished = true;
          },
        },
      ],
      silentLogger,
      () => 0,
    );
    runner.start();
    await sleep(10); // the first run is now in progress
    await runner.stop();
    expect(finished).toBe(true);
    expect(sawAbort).toBe(true);
  });
});
