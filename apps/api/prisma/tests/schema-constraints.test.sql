-- =============================================================================
-- Database constraint tests
--
-- Proves that the database itself rejects invalid data, independent of the
-- application code. Each test checks that the SPECIFIC named constraint fires.
--
-- Run against a freshly migrated database, e.g.:
--   docker compose exec -T postgres psql -U app -d shop -v ON_ERROR_STOP=1 \
--     -f - < apps/api/prisma/tests/schema-constraints.test.sql
--
-- Everything runs inside one transaction that is rolled back at the end, so
-- the database is left unchanged. Any failure aborts with an error message.
-- =============================================================================

BEGIN;

-- Helper: run a statement and require that it fails on the named constraint.
CREATE FUNCTION pg_temp.expect_violation(stmt text, expected_constraint text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  got_constraint text;
BEGIN
  BEGIN
    EXECUTE stmt;
  EXCEPTION
    WHEN check_violation OR unique_violation OR foreign_key_violation OR not_null_violation THEN
      GET STACKED DIAGNOSTICS got_constraint = CONSTRAINT_NAME;
      IF got_constraint IS DISTINCT FROM expected_constraint THEN
        RAISE EXCEPTION 'FAIL: expected constraint %, got % (statement: %)',
          expected_constraint, got_constraint, stmt;
      END IF;
      RAISE NOTICE 'ok - % rejected', expected_constraint;
      RETURN;
  END;
  RAISE EXCEPTION 'FAIL: expected % to reject: %', expected_constraint, stmt;
END $$;

CREATE FUNCTION pg_temp.ok(test_name text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  RAISE NOTICE 'ok - %', test_name;
END $$;

-- -----------------------------------------------------------------------------
-- Fixtures (fixed IDs so tests can refer to them)
-- -----------------------------------------------------------------------------
INSERT INTO users (id, email, password_hash, name, updated_at) VALUES
  ('00000000-0000-7000-8000-000000000001', 'alice@example.com', 'x', 'Alice', now());

INSERT INTO categories (id, name, slug, updated_at) VALUES
  ('00000000-0000-7000-8000-0000000000c1', 'Mugs', 'mugs', now());

INSERT INTO products (id, name, slug, category_id, updated_at) VALUES
  ('00000000-0000-7000-8000-0000000000a1', 'Blue Mug', 'blue-mug', '00000000-0000-7000-8000-0000000000c1', now());

INSERT INTO product_variants (id, product_id, sku, option_signature, price_cents, stock_on_hand, updated_at) VALUES
  ('00000000-0000-7000-8000-0000000000b1', '00000000-0000-7000-8000-0000000000a1', 'MUG-BLUE-S', 'size=s', 1500, 5, now()),
  ('00000000-0000-7000-8000-0000000000b2', '00000000-0000-7000-8000-0000000000a1', 'MUG-BLUE-L', 'size=l', 1900, 1, now());

INSERT INTO orders (id, order_number, user_id, email, subtotal_cents, shipping_cents, tax_cents, total_cents,
                    ship_name, ship_line1, ship_city, ship_postal_code, ship_country, reservation_expires_at, updated_at)
VALUES ('00000000-0000-7000-8000-0000000000d1', 'ORD-AAAA0001', '00000000-0000-7000-8000-000000000001',
        'alice@example.com', 3000, 500, 0, 3500, 'Alice', '1 Main St', 'Springfield', '12345', 'US',
        now() + interval '15 minutes', now());

-- -----------------------------------------------------------------------------
-- users
-- -----------------------------------------------------------------------------
SELECT pg_temp.expect_violation($$
  INSERT INTO users (id, email, password_hash, name, updated_at)
  VALUES (gen_random_uuid(), 'Bob@Example.com', 'x', 'Bob', now()) $$,
  'users_email_lowercase_check');

SELECT pg_temp.expect_violation($$
  INSERT INTO users (id, email, password_hash, name, updated_at)
  VALUES (gen_random_uuid(), 'alice@example.com', 'x', 'Alice 2', now()) $$,
  'users_email_key');

-- -----------------------------------------------------------------------------
-- catalog
-- -----------------------------------------------------------------------------
SELECT pg_temp.expect_violation($$
  INSERT INTO products (id, name, slug, updated_at) VALUES (gen_random_uuid(), 'Bad', 'Bad Slug!', now()) $$,
  'products_slug_format_check');

SELECT pg_temp.expect_violation($$
  UPDATE categories SET parent_id = id WHERE slug = 'mugs' $$,
  'categories_not_own_parent_check');

SELECT pg_temp.expect_violation($$
  INSERT INTO product_variants (id, product_id, sku, option_signature, price_cents, updated_at)
  VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000a1', 'MUG-BLUE-S2', 'size=s', 1500, now()) $$,
  'product_variants_product_id_option_signature_key');

SELECT pg_temp.expect_violation($$
  INSERT INTO product_variants (id, product_id, sku, option_signature, price_cents, updated_at)
  VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000a1', 'MUG-BLUE-S', 'size=xl', 1500, now()) $$,
  'product_variants_sku_key');

SELECT pg_temp.expect_violation($$
  UPDATE product_variants SET price_cents = -1 WHERE sku = 'MUG-BLUE-S' $$,
  'product_variants_price_check');

SELECT pg_temp.expect_violation($$
  UPDATE product_variants SET compare_at_price_cents = 1500 WHERE sku = 'MUG-BLUE-S' $$,
  'product_variants_compare_at_check');

-- -----------------------------------------------------------------------------
-- inventory: overselling protection
-- -----------------------------------------------------------------------------
SELECT pg_temp.expect_violation($$
  UPDATE product_variants SET stock_on_hand = -1 WHERE sku = 'MUG-BLUE-S' $$,
  'product_variants_on_hand_check');

SELECT pg_temp.expect_violation($$
  UPDATE product_variants SET stock_reserved = 6 WHERE sku = 'MUG-BLUE-S' $$,
  'product_variants_reserved_le_on_hand_check');

-- The exact reservation statement the inventory module will use:
-- it must succeed while stock is available and update 0 rows once it is not.
DO $$
DECLARE n int;
BEGIN
  UPDATE product_variants SET stock_reserved = stock_reserved + 3
   WHERE id = '00000000-0000-7000-8000-0000000000b1' AND stock_on_hand - stock_reserved >= 3;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'FAIL: first reservation of 3/5 should succeed'; END IF;

  UPDATE product_variants SET stock_reserved = stock_reserved + 3
   WHERE id = '00000000-0000-7000-8000-0000000000b1' AND stock_on_hand - stock_reserved >= 3;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'FAIL: second reservation of 3 with only 2 available must update 0 rows'; END IF;

  IF (SELECT stock_on_hand - stock_reserved FROM product_variants WHERE id = '00000000-0000-7000-8000-0000000000b1') <> 2 THEN
    RAISE EXCEPTION 'FAIL: available stock should be 2';
  END IF;
  PERFORM pg_temp.ok('conditional reservation stops at available stock');
END $$;

-- An admin cannot lower on-hand stock below what is already reserved.
SELECT pg_temp.expect_violation($$
  UPDATE product_variants SET stock_on_hand = 2 WHERE id = '00000000-0000-7000-8000-0000000000b1' $$,
  'product_variants_reserved_le_on_hand_check');

SELECT pg_temp.expect_violation($$
  INSERT INTO inventory_movements (variant_id, delta, stock_after, reason)
  VALUES ('00000000-0000-7000-8000-0000000000b1', 0, 5, 'ADJUSTMENT') $$,
  'inventory_movements_delta_check');

-- -----------------------------------------------------------------------------
-- carts
-- -----------------------------------------------------------------------------
SELECT pg_temp.expect_violation($$
  INSERT INTO carts (id, user_id, guest_token_hash, updated_at)
  VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000001', repeat('a', 64), now()) $$,
  'carts_one_owner_check');

SELECT pg_temp.expect_violation($$
  INSERT INTO carts (id, updated_at) VALUES (gen_random_uuid(), now()) $$,
  'carts_one_owner_check');

INSERT INTO carts (id, guest_token_hash, updated_at)
VALUES ('00000000-0000-7000-8000-0000000000e1', repeat('b', 64), now());

SELECT pg_temp.expect_violation($$
  INSERT INTO cart_items (id, cart_id, variant_id, quantity, updated_at)
  VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000e1', '00000000-0000-7000-8000-0000000000b1', 0, now()) $$,
  'cart_items_quantity_check');

INSERT INTO cart_items (id, cart_id, variant_id, quantity, updated_at)
VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000e1', '00000000-0000-7000-8000-0000000000b1', 1, now());

SELECT pg_temp.expect_violation($$
  INSERT INTO cart_items (id, cart_id, variant_id, quantity, updated_at)
  VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000e1', '00000000-0000-7000-8000-0000000000b1', 2, now()) $$,
  'cart_items_cart_id_variant_id_key');

-- -----------------------------------------------------------------------------
-- orders
-- -----------------------------------------------------------------------------
SELECT pg_temp.expect_violation($$
  UPDATE orders SET total_cents = 9999 WHERE order_number = 'ORD-AAAA0001' $$,
  'orders_total_check');

SELECT pg_temp.expect_violation($$
  UPDATE orders SET order_number = 'ORD-1' WHERE order_number = 'ORD-AAAA0001' $$,
  'orders_order_number_format_check');

SELECT pg_temp.expect_violation($$
  INSERT INTO orders (id, order_number, email, subtotal_cents, shipping_cents, tax_cents, total_cents,
                      ship_name, ship_line1, ship_city, ship_postal_code, ship_country, reservation_expires_at, updated_at)
  VALUES (gen_random_uuid(), 'ORD-GUEST001', 'guest@example.com', 100, 0, 0, 100,
          'G', 'x', 'y', '1', 'US', now(), now()) $$,
  'orders_owner_check');

SELECT pg_temp.expect_violation($$
  UPDATE orders SET status = 'PAID' WHERE order_number = 'ORD-AAAA0001' $$,
  'orders_paid_at_check');

SELECT pg_temp.expect_violation($$
  UPDATE orders SET needs_review = true WHERE order_number = 'ORD-AAAA0001' $$,
  'orders_review_reason_check');

SELECT pg_temp.expect_violation($$
  INSERT INTO order_items (id, order_id, variant_id, product_id, product_name, sku, unit_price_cents, quantity, line_total_cents)
  VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000d1', '00000000-0000-7000-8000-0000000000b1',
          '00000000-0000-7000-8000-0000000000a1', 'Blue Mug', 'MUG-BLUE-S', 1500, 2, 2999) $$,
  'order_items_line_total_check');

-- A variant that appears on an order cannot be deleted.
INSERT INTO order_items (id, order_id, variant_id, product_id, product_name, sku, unit_price_cents, quantity, line_total_cents)
VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000d1', '00000000-0000-7000-8000-0000000000b1',
        '00000000-0000-7000-8000-0000000000a1', 'Blue Mug', 'MUG-BLUE-S', 1500, 2, 3000);

SELECT pg_temp.expect_violation($$
  DELETE FROM product_variants WHERE id = '00000000-0000-7000-8000-0000000000b1' $$,
  'order_items_variant_id_fkey');

-- A user who has orders cannot be hard-deleted.
SELECT pg_temp.expect_violation($$
  DELETE FROM users WHERE id = '00000000-0000-7000-8000-000000000001' $$,
  'orders_user_id_fkey');

-- The conditional state change used by capture: only the first caller wins.
DO $$
DECLARE n int;
BEGIN
  UPDATE orders SET status = 'CAPTURING'
   WHERE id = '00000000-0000-7000-8000-0000000000d1' AND status = 'PENDING_PAYMENT' AND reservation_expires_at > now();
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'FAIL: first PENDING_PAYMENT -> CAPTURING should update 1 row'; END IF;

  UPDATE orders SET status = 'CAPTURING'
   WHERE id = '00000000-0000-7000-8000-0000000000d1' AND status = 'PENDING_PAYMENT' AND reservation_expires_at > now();
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'FAIL: second transition must update 0 rows'; END IF;
  PERFORM pg_temp.ok('conditional order transition is applied only once');
END $$;

-- -----------------------------------------------------------------------------
-- payments: duplicate-payment protection
-- -----------------------------------------------------------------------------
INSERT INTO payments (id, order_id, active_order_id, provider_order_id, amount_cents, updated_at)
VALUES ('00000000-0000-7000-8000-0000000000f1', '00000000-0000-7000-8000-0000000000d1',
        '00000000-0000-7000-8000-0000000000d1', 'PAYPAL-ORDER-1', 3500, now());

-- A second live payment for the same order is impossible.
SELECT pg_temp.expect_violation($$
  INSERT INTO payments (id, order_id, active_order_id, provider_order_id, amount_cents, updated_at)
  VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000d1',
          '00000000-0000-7000-8000-0000000000d1', 'PAYPAL-ORDER-2', 3500, now()) $$,
  'payments_active_order_id_key');

-- The same PayPal order cannot be recorded twice.
SELECT pg_temp.expect_violation($$
  INSERT INTO payments (id, order_id, provider_order_id, status, amount_cents, updated_at)
  VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000d1', 'PAYPAL-ORDER-1', 'FAILED', 3500, now()) $$,
  'payments_provider_order_id_key');

-- A live payment must hold the active marker ...
SELECT pg_temp.expect_violation($$
  UPDATE payments SET active_order_id = NULL WHERE id = '00000000-0000-7000-8000-0000000000f1' $$,
  'payments_active_order_status_check');

-- ... and it may only point at its own order.
SELECT pg_temp.expect_violation($$
  UPDATE payments SET active_order_id = '00000000-0000-7000-8000-000000000001' WHERE id = '00000000-0000-7000-8000-0000000000f1' $$,
  'payments_active_order_match_check');

SELECT pg_temp.expect_violation($$
  UPDATE payments SET status = 'COMPLETED' WHERE id = '00000000-0000-7000-8000-0000000000f1' $$,
  'payments_capture_id_check');

-- After the first payment fails (marker cleared), a new payment is allowed.
DO $$
BEGIN
  UPDATE payments SET status = 'FAILED', active_order_id = NULL, failure_code = 'INSTRUMENT_DECLINED'
   WHERE id = '00000000-0000-7000-8000-0000000000f1';
  INSERT INTO payments (id, order_id, active_order_id, provider_order_id, amount_cents, updated_at)
  VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000d1',
          '00000000-0000-7000-8000-0000000000d1', 'PAYPAL-ORDER-3', 3500, now());
  PERFORM pg_temp.ok('new payment allowed after the previous one failed');
END $$;

-- The same webhook event can only be recorded once.
INSERT INTO webhook_events (id, provider, event_type) VALUES ('WH-1', 'PAYPAL', 'PAYMENT.CAPTURE.COMPLETED');
SELECT pg_temp.expect_violation($$
  INSERT INTO webhook_events (id, provider, event_type) VALUES ('WH-1', 'PAYPAL', 'PAYMENT.CAPTURE.COMPLETED') $$,
  'webhook_events_pkey');

-- -----------------------------------------------------------------------------
-- idempotency keys
-- -----------------------------------------------------------------------------
INSERT INTO idempotency_keys (scope, route, key, request_hash)
VALUES ('user-1', 'POST /api/v1/checkout', 'key-1', repeat('c', 64));

SELECT pg_temp.expect_violation($$
  INSERT INTO idempotency_keys (scope, route, key, request_hash)
  VALUES ('user-1', 'POST /api/v1/checkout', 'key-1', repeat('c', 64)) $$,
  'idempotency_keys_pkey');

SELECT pg_temp.expect_violation($$
  UPDATE idempotency_keys SET status = 'COMPLETED' WHERE key = 'key-1' $$,
  'idempotency_keys_completed_check');

-- -----------------------------------------------------------------------------
-- search: trigram index exists and case-insensitive partial search works
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'products_name_trgm_idx') THEN
    RAISE EXCEPTION 'FAIL: products_name_trgm_idx missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM products WHERE name ILIKE '%blue m%') THEN
    RAISE EXCEPTION 'FAIL: ILIKE search did not find "Blue Mug"';
  END IF;
  PERFORM pg_temp.ok('trigram search index present and partial search works');
END $$;

DO $$ BEGIN RAISE NOTICE 'ALL SCHEMA CONSTRAINT TESTS PASSED'; END $$;

ROLLBACK;
