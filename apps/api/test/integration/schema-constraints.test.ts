import { readFileSync } from "node:fs";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { TEST_DATABASE_URL } from "../support/test-env.js";

/**
 * Runs prisma/tests/schema-constraints.test.sql (Step 3) against the migrated
 * test database, so the database-level rules are checked on every test run.
 * The SQL file reports each passed assertion as a NOTICE "ok - …" and rolls
 * back at the end.
 */
describe("database constraints (schema-constraints.test.sql)", () => {
  it("passes every assertion", async () => {
    const sql = readFileSync(new URL("../../prisma/tests/schema-constraints.test.sql", import.meta.url), "utf8");
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    const notices: string[] = [];
    client.on("notice", (n) => notices.push(n.message ?? ""));
    await client.connect();
    try {
      await client.query(sql);
    } finally {
      await client.end();
    }
    const oks = notices.filter((m) => m.startsWith("ok - "));
    expect(oks).toHaveLength(36);
    expect(notices).toContain("ALL SCHEMA CONSTRAINT TESTS PASSED");
  });
});
