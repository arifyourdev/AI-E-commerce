// Prisma 7 configuration. The database URL lives here (not in schema.prisma).
//
// Prisma 7 does not load .env files by itself. For local development we load
// the repository-root .env (if present) using Node's built-in loader; in
// containers and CI, DATABASE_URL comes from the real environment.
import { existsSync } from "node:fs";
import { defineConfig } from "prisma/config";

const rootEnvFile = "../../.env"; // npm workspace scripts run in apps/api
if (!process.env.DATABASE_URL && existsSync(rootEnvFile)) {
  process.loadEnvFile(rootEnvFile);
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx prisma/seed.ts",
  },
  datasource: {
    // Not required by `prisma generate` (e.g. during the Docker build), so an
    // unset variable is allowed here; migrate/seed commands fail clearly if
    // it is missing.
    url: process.env.DATABASE_URL ?? "",
  },
});
