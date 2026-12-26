import { buildContainer } from "./container.js";
import { JobRunner } from "./common/jobs/job-runner.js";
import { installShutdownHandlers } from "./common/lifecycle/shutdown.js";
import { loadEnv } from "./config/env.js";

const env = loadEnv();
const container = buildContainer(env);
const logger = container.logger.child({ process: "worker" });

await container.connect();
const runner = new JobRunner(container.jobs, logger);
runner.start();

installShutdownHandlers(logger, env.SHUTDOWN_TIMEOUT_MS, async () => {
  await runner.stop(); // let running jobs finish their current batch
  await container.dispose();
});
