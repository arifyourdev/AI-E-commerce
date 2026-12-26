import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_DATABASE_URL } from "../support/test-env.js";

/**
 * The overselling guarantee under REAL concurrency (the case PGlite could not
 * test in Step 3): many separate connections race for the same last units.
 * test/integration/inventory.test.ts repeats this through the inventory service.
 */
const STOCK = 5;
const BUYERS = 30;

let pool: pg.Pool;
let variantId: string;

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: BUYERS });
  const productId = randomUUID();
  variantId = randomUUID();
  await pool.query(
    `INSERT INTO products (id, name, slug, updated_at) VALUES ($1, 'Race Mug', $2, now())`,
    [productId, `race-mug-${productId.slice(0, 8)}`],
  );
  await pool.query(
    `INSERT INTO product_variants (id, product_id, sku, price_cents, stock_on_hand, updated_at)
     VALUES ($1, $2, $3, 1000, $4, now())`,
    [variantId, productId, `RACE-${productId.slice(0, 8)}`, STOCK],
  );
});

afterAll(async () => {
  await pool.end();
});

/** The exact reservation statement from the architecture (§5.1), in its own transaction. */
async function tryReserve(qty: number): Promise<boolean> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `UPDATE product_variants
          SET stock_reserved = stock_reserved + $2
        WHERE id = $1 AND stock_on_hand - stock_reserved >= $2`,
      [variantId, qty],
    );
    await client.query("COMMIT");
    return result.rowCount === 1;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

describe("stock reservation under concurrency", () => {
  it(`${BUYERS} concurrent buyers for ${STOCK} units: exactly ${STOCK} succeed, none oversold`, async () => {
    const results = await Promise.all(Array.from({ length: BUYERS }, () => tryReserve(1)));

    expect(results.filter(Boolean)).toHaveLength(STOCK);
    const { rows } = await pool.query(
      "SELECT stock_on_hand, stock_reserved FROM product_variants WHERE id = $1",
      [variantId],
    );
    expect(rows[0]).toEqual({ stock_on_hand: STOCK, stock_reserved: STOCK });
  });
});
