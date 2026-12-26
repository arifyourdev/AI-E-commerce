import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Connection settings for integration tests.
 *
 * Tests NEVER use the development database: the database name gets a "_test"
 * suffix (created by infra/postgres/init), and Redis uses logical database 15.
 * Override with TEST_DATABASE_URL / TEST_REDIS_URL (e.g. in CI).
 */
const rootEnv = fileURLToPath(new URL("../../../../.env", import.meta.url));
if (!process.env.DATABASE_URL && existsSync(rootEnv)) process.loadEnvFile(rootEnv);

function deriveTestDatabaseUrl(): string {
  if (process.env.TEST_DATABASE_URL) return process.env.TEST_DATABASE_URL;
  const base = new URL(process.env.DATABASE_URL ?? "postgresql://app:app_dev_password@localhost:5433/shop");
  base.pathname = `${base.pathname.replace(/^\//, "").replace(/_test$/, "")}_test`;
  return base.toString();
}

function deriveTestRedisUrl(): string {
  if (process.env.TEST_REDIS_URL) return process.env.TEST_REDIS_URL;
  const base = new URL(process.env.REDIS_URL ?? "redis://localhost:6379/0");
  base.pathname = "/15";
  return base.toString();
}

export const TEST_DATABASE_URL = deriveTestDatabaseUrl();
export const TEST_REDIS_URL = deriveTestRedisUrl();

/** A Redis URL where nothing listens, for "Redis is down" tests. */
export const UNREACHABLE_REDIS_URL = "redis://127.0.0.1:6399/0";

export function assertIsTestDatabase(url: string): void {
  const name = new URL(url).pathname.replace(/^\//, "");
  if (!name.endsWith("_test")) {
    throw new Error(`Refusing to run integration tests against "${name}": the database name must end in "_test".`);
  }
}
