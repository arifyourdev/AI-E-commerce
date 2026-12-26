# Module 3 — Inventory (stock API, admin adjustments, low stock)

Status: **complete**. 161 unit tests and 82 integration tests pass across all modules (32 unit and 16 integration tests are new). `tsc` and `eslint` report no errors. A smoke test against the dev server passed.

This module covers INV-1..INV-5 from [01-requirements-analysis.md](01-requirements-analysis.md) and the overselling design in §5.1 there.

## 1. What it does

| Capability | How |
|---|---|
| Stock model (INV-1) | `product_variants.stock_on_hand` and `stock_reserved`; available = on hand − reserved. Set up in Module 0's schema. |
| No overselling (INV-3) | Every reservation is **one conditional UPDATE** (`… WHERE stock_on_hand - stock_reserved >= qty`). The check and the change happen under the same row lock. A `CHECK (stock_reserved <= stock_on_hand)` constraint is the last line of defence. |
| Reserve / release (INV-4) | `InventoryService.reserve` and `release`, run inside the caller's transaction (checkout, cancel, expiry). The 15-minute expiry job belongs to Module 5, because it changes order status in the same transaction. |
| Sale and refund | `commitSale` (payment captured: on hand −qty, reserved −qty) and `restock` (refund: on hand +qty). Both write audit rows tied to the order. |
| Admin adjustments (INV-2) | `POST /admin/inventory/variants/:id/adjustments`, with a reason, a note, the acting admin, and optimistic concurrency (`expectedStockOnHand`). |
| Audit trail (INV-2) | Every change to on-hand stock writes an `inventory_movements` row in the same transaction: who, why, delta and the resulting `stockAfter`. Reservations are not logged; they are derived from unpaid orders. |
| Low stock (INV-5) | `GET /admin/inventory/low-stock`: sellable variants with available ≤ threshold, emptiest first. A reservation that crosses the threshold also logs an `inventory.low_stock` warning event. |

### Assumptions (new in this module)

- **A-M3-1** Adjustments are **deltas** (+5, −2), not "set to 17". A delta never overwrites someone else's change. An admin UI that wants "set to N" sends `delta = N − shown` plus `expectedStockOnHand = shown`, and gets a 409 if the stock moved meanwhile.
- **A-M3-2** A RESTOCK must add stock. Removing stock is an ADJUSTMENT and needs a note (damage, stock count). `SALE`, `REFUND_RESTOCK` and `INITIAL_STOCK` are written only by the system.
- **A-M3-3** Only **sellable** stock can be reserved: an active variant of an active, not deleted product. Release, commit and restock work regardless, so an order in progress never gets stuck because an admin hid a product.
- **A-M3-4** The low-stock list shows only sellable variants; an inactive draft product is not urgent. A variant with threshold 0 appears only when it is sold out.
- **A-M3-5** "Alert" means the admin list plus a structured log event (`inventory.low_stock`) that a log-based alert rule can pick up. E-mail or Slack notifications are not in the brief.
- **A-M3-6** Movement history is only available while the product is not deleted (same visibility as the admin product view). The rows themselves are never deleted.

## 2. Folder structure (new and changed)

```
apps/api/src/
├── container.ts                        # wires inventory; exposes container.inventory; mounts /admin/inventory
└── modules/inventory/                  # NEW
    ├── index.ts                        # public interface (other modules import only this)
    ├── inventory.types.ts              # StockLine, StockLevel, Movement, VariantStockView, Page
    ├── inventory.errors.ts             # InsufficientStockError 409, StockChanged 409, StockBelowReserved 422,
    │                                   # StockLimit 422, InventoryInvariantError (bug → 500)
    ├── inventory.schemas.ts            # zod: adjustment body, paging
    ├── inventory.repository.ts         # conditional UPDATEs (raw, parameterised SQL), movements, low-stock query
    ├── inventory.service.ts            # reserve / release / commitSale / restock / getAvailable + normalizeLines
    ├── inventory-admin.service.ts      # getStock, adjustStock, listMovements, listLowStock
    ├── inventory.controller.ts
    └── inventory.routes.ts             # /admin/inventory/*, ADMIN only, Cache-Control: no-store
apps/api/test/
├── unit/inventory-service.test.ts      # NEW: in-memory repository; ordering, merging, errors, audit rows, cache rule
├── unit/inventory-schemas.test.ts      # NEW
└── integration/inventory.test.ts       # NEW: HTTP + stock API + real concurrency on PostgreSQL
docs/02-system-architecture.md, docs/03-database-schema.md   # updated (method names, low-stock caching, verified concurrency)
```

## 3. The stock API (for cart, orders and payments)

```ts
// Every write takes the CALLER's transaction, so the order change and the
// stock change commit or roll back together.
await transaction(async (tx) => {
  const order = await orders.create(..., tx);
  await inventory.reserve(order.lines, tx);         // throws InsufficientStockError → whole tx rolls back
});
await transaction(async (tx) => { await orders.markPaid(id, tx); await inventory.commitSale(lines, id, tx); });
await transaction(async (tx) => { await orders.expire(id, tx);   await inventory.release(lines, tx); });
await transaction(async (tx) => { await orders.refund(id, tx);   await inventory.restock(lines, id, adminId, tx); });
const available = await inventory.getAvailable([variantId]);  // cart hint only (CART-3)
```

| Method | SQL condition (0 rows = refused) | On refusal |
|---|---|---|
| `reserve` | `v.stock_on_hand - v.stock_reserved >= qty` AND variant active AND product active and not deleted | Collects every short line, then throws **409 `INSUFFICIENT_STOCK`** with `details.items[] = {variantId, requested, available}` |
| `release` | `stock_reserved >= qty` | `InventoryInvariantError` (500): releasing twice is a bug in the caller |
| `commitSale` | `stock_reserved >= qty` (so on hand cannot go negative) | `InventoryInvariantError` (500) |
| `restock` | variant exists | `InventoryInvariantError` (500) |

**Deadlock prevention.** `normalizeLines` merges duplicate variants (2 + 2 of the same mug is checked as 4), lower-cases the IDs and sorts them. Every checkout therefore locks rows in the same order. The integration test proves this matters: with the sort disabled, 40 opposite-order checkouts fail with Postgres `40P01 deadlock detected`. With the sort, all 40 succeed.

**Why release and commit refuse instead of clamping at 0.** A double release would otherwise silently give away stock that another order holds. Throwing rolls back the caller's transaction, and the error is logged as a 500, so the bug surfaces instead of corrupting counts.

## 4. Admin adjustments: how a change is made safe

```
BEGIN
  SELECT … FROM product_variants v JOIN products p … WHERE v.id = $1 AND p.deleted_at IS NULL FOR UPDATE OF v
  -- checks in code, against locked numbers:
  --   expectedStockOnHand given and different → 409 STOCK_CHANGED
  --   on_hand + delta < reserved              → 422 STOCK_BELOW_RESERVED (details.minimumDelta)
  --   on_hand + delta > 1,000,000             → 422 STOCK_LIMIT_EXCEEDED
  UPDATE product_variants SET stock_on_hand = $new, updated_at = now() WHERE id = $1
  INSERT INTO inventory_movements (variant_id, delta, stock_after, reason, actor_user_id, note) …
COMMIT
→ only if the variant went in or out of stock: increment catalog:gen (listing in-stock flags)
```

Admin changes lock the row first and then check (rather than a single conditional UPDATE) so the API can say exactly **why** a change was refused. That costs one extra round trip, and admin traffic is tiny. Checkouts racing the same row simply wait for the lock, so neither side loses an update; this is tested.

## 5. API reference

All routes are under `/api/v1/admin/inventory`. They need an ADMIN access token (`Authorization: Bearer …`) and are sent with `Cache-Control: no-store`.

#### GET /variants/:id → 200
```json
{ "stock": { "variantId": "01a288c3-…", "productId": "01a288c3-…", "productName": "Classic Tee",
  "sku": "TEE-BLK-S", "optionSignature": "colour=black|size=s",
  "stockOnHand": 25, "stockReserved": 0, "available": 25, "lowStockThreshold": 5, "lowStock": false, "isActive": true } }
```

#### POST /variants/:id/adjustments → 201
```json
// request
{ "delta": 5, "reason": "RESTOCK", "note": "PO-1001", "expectedStockOnHand": 25 }
// response
{ "stock": { "variantId": "01a288c3-…", "sku": "TEE-BLK-S", "stockOnHand": 30, "stockReserved": 0, "available": 30, "lowStock": false, … },
  "movement": { "id": "42", "variantId": "01a288c3-…", "delta": 5, "stockAfter": 30, "reason": "RESTOCK",
                "orderId": null, "actorUserId": "0193…", "note": "PO-1001", "createdAt": "2026-12-18T10:47:53.320Z" } }
```
| Field | Rule |
|---|---|
| `delta` | Integer, not 0, between −1,000,000 and 1,000,000 |
| `reason` | `RESTOCK` (delta must be > 0) or `ADJUSTMENT` (needs `note`) |
| `note` | 1–500 characters, trimmed |
| `expectedStockOnHand` | Optional, recommended. The on-hand value the admin saw; refuses stale and double-submitted forms |

Movement IDs are strings, because the column is BIGSERIAL and JSON numbers lose precision above 2^53.

#### GET /variants/:id/movements?page=1&limit=50 → 200
Newest first: `{ "items": [Movement…], "page": 1, "limit": 50, "hasMore": false }`. `limit` is at most 100.

#### GET /low-stock?page=1&limit=50 → 200
```json
{ "items": [
    { "sku": "TEE-WHT-L", "productName": "Classic Tee", "optionSignature": "colour=white|size=l", "available": 0, "lowStockThreshold": 5, "lowStock": true, … },
    { "sku": "POUR-CER", "productName": "Ceramic Pour-Over", "optionSignature": "", "available": 3, "lowStockThreshold": 5, "lowStock": true, … } ],
  "page": 1, "limit": 50, "hasMore": false }
```
Sorted by available ascending, then SKU. The response above is from the seed data on the dev server.

## 6. Errors

| Status | Code | When |
|---|---|---|
| 400 | `VALIDATION_FAILED` | Bad body or query (e.g. `delta: 0`, RESTOCK with negative delta, ADJUSTMENT without note, `reason: "SALE"`, unknown field, bad UUID) |
| 401 | `UNAUTHORIZED` / `TOKEN_EXPIRED` | No or invalid token |
| 403 | `FORBIDDEN` | Not an admin |
| 404 | `VARIANT_NOT_FOUND` | Unknown variant, or its product is deleted |
| 409 | `STOCK_CHANGED` | `expectedStockOnHand` differs; `details.currentStockOnHand` |
| 409 | `INSUFFICIENT_STOCK` | (stock API, returned by checkout in Module 5) `details.items[]` per short variant |
| 422 | `STOCK_BELOW_RESERVED` | The result would be below reserved units; `details: {stockOnHand, stockReserved, minimumDelta}` |
| 422 | `STOCK_LIMIT_EXCEEDED` | The result would exceed 1,000,000 |
| 500 | `INTERNAL_ERROR` | `InventoryInvariantError` (release, commit or restock beyond what is reserved): a bug; logged in full, transaction rolled back |

## 7. Tests

**Unit, `inventory-service.test.ts`** (in-memory repository with the same conditions as the SQL):
- `normalizeLines`: merges duplicates (case-insensitive IDs), sorts by ID, rejects 0, negative, fractional and NaN quantities.
- `reserve`: runs in ID order; reports every short line with what is available (unknown and unsellable count as 0); checks the merged quantity; logs `inventory.low_stock` exactly once, when the threshold is crossed.
- `release`, `commitSale`, `restock`: correct counters; SALE and REFUND_RESTOCK audit rows carry the order and actor; over-release and commit without a reservation throw `InventoryInvariantError`.
- `adjustStock`: applies and audits; stale `expectedStockOnHand` → 409 with no audit row; below reserved and over the maximum → 422; unknown variant → 404; the catalog cache is invalidated only on an in-stock ↔ out-of-stock flip.

**Unit, `inventory-schemas.test.ts`:** the adjustment rules above, unknown fields, UUID check, paging defaults and coercion, limit cap.

**Integration, `inventory.test.ts`** (PostgreSQL 16 and Redis in Docker):

| Test | Proves |
|---|---|
| Admin access | 401 without a token, 403 for a customer, `no-store` |
| Restock flow | Stock view, 201 result, the movement records actor, reason and note; history newest first |
| Double submit | Same body with `expectedStockOnHand` twice → the second gets 409, stock changed once |
| Below reserved | 422 with `minimumDelta`; the allowed delta then succeeds |
| Validation / 404 | ADJUSTMENT without a note, a system-only reason, unknown variant (adjust and history) |
| Listing refresh | A cached listing shows `inStock: false`; after a restock it shows `true` straight away |
| 10 concurrent adjustments | No lost updates (on hand 20); audit `stockAfter` values are exactly 2, 4, … 20 |
| Low-stock list | Order by available; reservations count; inactive products are hidden; paging |
| All-or-nothing reserve | One short line rolls back the others; the error lists the short line |
| Not for sale | Inactive variant and deleted product cannot be reserved; `getAvailable` reports 0 |
| Order life | reserve → commitSale → restock: counters and SALE / REFUND_RESTOCK movements with the order ID |
| Double release | The second release throws and changes nothing |
| **30 buyers, 5 units** | Exactly 5 reservations succeed through the service; 25 get `INSUFFICIENT_STOCK`; reserved = 5 |
| **Opposite-order checkouts** | 40 concurrent A+B / B+A checkouts: no deadlock (verified to fail with `40P01` when the sort is removed) |
| Adjustments racing checkouts | 10 restocks + 10 reservations at once → on hand 20, reserved 10 |
| CHECK constraint | A raw UPDATE that bypasses the service still cannot oversell |

## 8. Verification

| Check | Result |
|---|---|
| `vitest --project unit` | 161 / 161 |
| `vitest --project integration` | 82 / 82 |
| `tsc --noEmit` | 0 errors |
| `eslint .` | 0 problems |
| Dev server smoke test (seed admin) | GET stock 200 `no-store`; low-stock list (TEE-WHT-L 0, POUR-CER 3, TEE-WHT-M 4); movements show the seed's INITIAL_STOCK; stale `expectedStockOnHand` 409; ADJUSTMENT without note 400; no token 401. No write was made to the dev database. |

## 9. Trade-offs

| Decision | Benefit | Cost |
|---|---|---|
| Conditional UPDATE per line, in a loop | Simple, provably race-free, exact per-line error details | N round trips per checkout (fine for carts of tens of lines). One set-based statement could not guarantee lock order |
| Report every short line, not just the first | The buyer fixes the whole cart at once | Locks on the other lines are held until the rollback (milliseconds) |
| Lock-then-check for admin adjustments | Precise error reasons | One extra round trip on a low-traffic path |
| Deltas + optional `expectedStockOnHand` instead of "set to N" | No lost updates; double submits are harmless | The UI must send the value it showed |
| Low-stock list read live, not cached | Admins see their own change at once | A scan per request; fine for thousands of variants, and the Module 7 dashboard can cache its summary |
| Catalog cache invalidated only on an in-stock flip, and never for sales | Checkouts do not wipe the catalog cache | Listing in-stock flags can be up to 60 s old after a sale empties a variant; detail pages, cart and checkout always read live stock |
| Low-stock "alert" as a log event | No new infrastructure | Someone must set up an alert rule on `inventory.low_stock` |
| `INITIAL_STOCK` is still written by the catalog module | Product creation stays one transaction without a cross-module call | Two modules write movements; both use the same table and fields |

**Next: Module 4, the cart.** Guest and customer carts, quantity limits against `getAvailable` (CART-3), and merging the guest cart at login (CART-4).
