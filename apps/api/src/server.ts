import { buildContainer } from "./container.js";
import { installShutdownHandlers } from "./common/lifecycle/shutdown.js";
import { loadEnv } from "./config/env.js";

const env = loadEnv(); // throws a readable error and stops if config is invalid
const container = buildContainer(env);
const { logger } = container;
await container.connect();

const app = container.createHttpApp();
const server = app.listen(env.PORT, () => {
  logger.info({ port: env.PORT, env: env.NODE_ENV }, "api listening");
});
// Slightly longer than nginx's keep-alive (75 s) so the proxy closes idle connections first.
server.keepAliveTimeout = 76_000;
server.headersTimeout = 77_000;

installShutdownHandlers(logger, env.SHUTDOWN_TIMEOUT_MS, async () => {
  // Stop accepting new connections and wait for in-flight requests, then close pools.
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeIdleConnections();
  });
  await container.dispose();
});
