# Module 5 — Orders (checkout, state machine, guest access, expiry)

Status: **complete**. 195 unit tests and 118 integration tests pass across all modules (19 unit and 23 integration tests are new). `tsc` and `eslint` report no errors. A guest-checkout smoke test against the dev server passed; its data was deleted afterwards.

This module covers ORD-1..ORD-8 from [01-requirements-analysis.md](01-requirements-analysis.md), the checkout flow and `CAPTURING` state from [02-system-architecture.md §6.2](02-system-architecture.md), and the idempotency design in §7 there.

## 1. What it does

| Requirement | How |
|---|---|
| ORD-1 Checkout from the cart | One transaction: lock the cart → reserve stock (Module 3) → copy product name, variant label, SKU and price into the order → compute totals → insert order, lines and first history row → empty the cart → complete the idempotency key. Any failure rolls back all of it. |
| ORD-2 State machine | One transition table (`order-state.ts`). Every change goes through `OrderLifecycle`, which locks the order row, checks the current status, updates it and writes `order_status_history`, together with the matching stock operation. Invalid moves return 409 `INVALID_STATE_TRANSITION`. |
| ORD-3 Customer orders | `GET /orders`, `GET /orders/:orderNumber`, `POST /orders/:orderNumber/cancel` (only while `PENDING_PAYMENT`; releases the stock). |
| ORD-4 Admin | `GET /admin/orders` (filter by status, needs-review flag, email), detail with the full history, `POST /admin/orders/:orderNumber/status` → `FULFILLED`, `DELIVERED` or `CANCELLED`. |
| ORD-5 Idempotency | `Idempotency-Key` header required. The key is stored in Postgres and completed in the same transaction as the order; a retry replays the stored response. |
| ORD-6 Expiry | `expire-reservations` job (every minute): `PENDING_PAYMENT` orders past `reservation_expires_at` → `EXPIRED`, stock released. |
| ORD-7 Guest access | Random order number `ORD-XXXXXXXX`. A 32-byte secret is placed in an `order_access` cookie scoped to that order's path; only its hash is stored. `POST /orders/lookup` takes number + email and returns status only, rate-limited. |
| ORD-8 No automatic linking | Guest orders keep `user_id = NULL`. Registering with the same email does not reveal them. |

### Payment port, ready for Module 6

`OrderLifecycle` already implements and tests the transitions payments need:

| Method | Move | Stock (same transaction) |
|---|---|---|
| `startCapture(orderId)` | `PENDING_PAYMENT → CAPTURING`, only if the reservation has not ended | stays reserved |
| `revertCapture(orderId, note, tx)` | `CAPTURING → PENDING_PAYMENT` (declined; buyer may retry) | stays reserved |
| `markPaid(orderId, note, tx)` | `CAPTURING → PAID` | `commitSale` (SALE movements) |
| `markRefunded(orderId, adminId, note, tx)` | `PAID | FULFILLED → REFUNDED` | `restock` (REFUND_RESTOCK movements) |
| `flagForReview(orderId, reason, tx)` | sets `needs_review`; blocks `FULFILLED` | — |

### Assumptions (new in this module)

- **A-M5-1 Order numbers** are `ORD-` plus 8 characters from `23456789ABCDEFGHJKMNPQRSTVWXYZ` (no 0/O, 1/I/L or U), matching the database CHECK `^ORD-[0-9A-Z]{8}$`: 6.6 × 10¹¹ possibilities, random rather than sequential. The requirements example `ORD-7KQ2-9XHM` had a dash the schema does not allow; it was corrected to `ORD-7KQ29XHM`. A collision is so unlikely (about 1 in 10⁸ even after a million orders) that it is not retried: the unique index makes checkout fail with a 500 and the buyer's retry succeeds.
- **A-M5-2 Public URLs use the order number**, not the internal UUID. It is public and not guessable, and it lets the guest cookie be scoped to `/api/v1/orders/<number>`. That path also covers the Module 6 payment routes, so the cookie is sent nowhere else.
- **A-M5-3 Pricing (A13)**: flat shipping `SHIPPING_FLAT_CENTS` (default 500) and tax `TAX_RATE_BPS` in basis points of the subtotal (default 0; 825 = 8.25 %), rounded half up in integer cents. Currency USD.
- **A-M5-4 Customers always use their account email**; an `email` in the body is ignored for them. Guests must send one.
- **A-M5-5 No merge during checkout.** If a signed-in buyer still has a guest cart cookie, checkout uses the account cart only, because merging there could add items the buyer has not seen. `GET /cart` merges as before.
- **A-M5-6 Optional price guard.** The storefront may send `expectedTotalCents` (the total it showed). If prices changed meanwhile, checkout stops with 409 `PRICE_CHANGED` and reserves nothing.
- **A-M5-7 Lookup is `POST /orders/lookup`**, not `GET` as first planned, so the email never appears in URLs, proxy logs or browser history.
- **A-M5-8 Admins can set only `FULFILLED`, `DELIVERED` and `CANCELLED`** (cancelling only while unpaid). `PAID` and `REFUNDED` come from payments (Module 6); `EXPIRED` only from the job.
- **A-M5-9 Idempotency keys are 8–100 characters of `A-Z a-z 0-9 _ -`** (a UUID fits). The scope is the user ID, or the guest's cart-token hash.

## 2. Folder structure (new and changed)

```
apps/api/src/
├── common/idempotency/idempotency.ts     # NEW: IdempotencyStore (Postgres), key parsing, canonical request hash
├── config/env.ts                         # + checkout / lookup rate limits, reservation minutes, shipping, tax
├── container.ts                          # wires orders; exposes orderLifecycle; adds the expiry job
├── jobs/expire-reservations.job.ts       # NEW: ORD-6
└── modules/
    ├── cart/cart.service.ts              # + lockForCheckout, describeVariants, clearLocked; guestCartHash exported
    └── orders/                           # NEW
        ├── index.ts
        ├── order-state.ts                # statuses, transition table, timestamps, order-number generator
        ├── orders.types.ts / orders.errors.ts / orders.schemas.ts
        ├── pricing.ts                    # computeTotals (integer cents)
        ├── orders.repository.ts          # create, lock-check-update transition + history, lists, expiry query
        ├── orders.mappers.ts             # buyer view, admin view, status-only view
        ├── order-lifecycle.service.ts    # every status change + its stock side effect; payment port
        ├── checkout.service.ts           # ORD-1 + ORD-5
        ├── orders.service.ts             # OrderService (buyer) + OrderAdminService
        ├── orders.controller.ts          # cookies, Idempotency-Key, Location, Idempotent-Replayed
        └── orders.routes.ts              # /checkout, /orders…, /admin/orders…
apps/api/test/
├── unit/orders-rules.test.ts             # NEW
└── integration/orders.test.ts            # NEW
.env.example; docs/01 (order number example); docs/02 (§7 step 4, lookup, payment paths)
```

Dependencies: `orders → cart` (through the `CheckoutCart` port), `orders → inventory` (`reserve` / `release` / `commitSale` / `restock`), `orders → users` (`findById`), `orders → auth` (middleware). Nothing imports `orders` except the container (and the Module 6 payments code).

## 3. Concurrency and consistency

| Risk | Protection | Tested |
|---|---|---|
| Overselling at checkout | Conditional reservation per variant in ID order (Module 3), inside the checkout transaction | 10 guests, 3 units → exactly 3 orders |
| Double submit / network retry | Idempotency key: the INSERT is the lock; the order and the key commit together | 5 simultaneous submits with one key → 1 order, others 201 replay or 409 `REQUEST_IN_PROGRESS` |
| Cancel racing expiry | `transition` locks the order row (`SELECT … FOR UPDATE`), then checks the status; the loser sees the new status | 5 rounds of cancel vs expire: exactly one wins each time, stock released once |
| Expiry racing payment | The expiry job only touches `PENDING_PAYMENT`; capture first moves the order to `CAPTURING` (only while the reservation is valid) | A `CAPTURING` order is never expired and keeps its stock |
| Stale prices | Prices are read inside the checkout transaction; optional `expectedTotalCents` guard | 409 `PRICE_CHANGED`, nothing reserved |
| Crash between key insert and order | An `IN_PROGRESS` key older than 60 s is taken over by the next attempt (compare-and-set on `created_at`) | 3 simultaneous retries of a stale key → exactly one takes it over |
| A second release of the same order | Inventory refuses to release more than is reserved (`InventoryInvariantError`), which rolls back | Module 3 |

## 4. API reference

All routes are under `/api/v1`. Responses carry `Cache-Control: no-store`. Writes that rely on cookies (checkout, cancel) need `X-Requested-With` and a same-origin `Origin`.

#### POST /checkout → 201
Headers: `Idempotency-Key: 3f1c0b2e-6a5d-4c1e-9b7f-2a8d4e6f1a90`, `X-Requested-With: XMLHttpRequest`, plus the `cart_token` cookie (guest) or `Authorization: Bearer …` (customer).
```json
{ "email": "guest@example.com",
  "shippingAddress": { "name": "Ada Lovelace", "line1": "1 Main St", "line2": "Apt 2", "city": "Springfield",
                       "region": "IL", "postalCode": "12345", "country": "US" },
  "phone": "+1 555 0100",
  "expectedTotalCents": 7208 }
```
Response headers: `Location: /api/v1/orders/ORD-6W9FNJMT`. Guests also get `Set-Cookie: order_access=…; Path=/api/v1/orders/ORD-6W9FNJMT; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000`. A replayed response has `Idempotent-Replayed: true`.
```json
{ "order": {
    "orderNumber": "ORD-6W9FNJMT", "status": "PENDING_PAYMENT", "email": "guest@example.com", "currency": "USD", "isGuest": true,
    "subtotalCents": 6197, "shippingCents": 500, "taxCents": 511, "totalCents": 7208,
    "items": [ { "variantId": "…", "productId": "…", "productName": "Classic Tee", "variantLabel": "S / Black", "sku": "TEE-BLK-S",
                 "unitPriceCents": 1999, "quantity": 2, "lineTotalCents": 3998 }, … ],
    "shippingAddress": { "name": "Ada Lovelace", "line1": "1 Main St", "line2": "Apt 2", "city": "Springfield", "region": "IL", "postalCode": "12345", "country": "US" },
    "phone": "+1 555 0100",
    "reservationExpiresAt": "2026-12-18T13:53:53.733Z",
    "createdAt": "2026-12-18T13:38:53.733Z", "paidAt": null, "fulfilledAt": null, "deliveredAt": null, "cancelledAt": null, "refundedAt": null,
    "timeline": [ { "status": "PENDING_PAYMENT", "at": "2026-12-18T13:38:53.733Z" } ] } }
```
(The totals above are from the integration test with tax at 8.25 %.)

#### GET /orders → 200 (customer)
`?page=1&limit=20` → `{ "items": [ { "orderNumber", "status", "currency", "totalCents", "itemCount", "createdAt" } ], "page", "limit", "hasMore" }`

#### GET /orders/:orderNumber → 200
For the owning customer (token) or the guest holding that order's cookie. Anyone else gets 404, exactly as for an order that does not exist. The body is the same as the checkout response. `reservationExpiresAt` is `null` once the order no longer holds stock.

#### POST /orders/:orderNumber/cancel → 200
Only while `PENDING_PAYMENT`. Returns the updated order; the stock is released.

#### POST /orders/lookup → 200
```json
// request
{ "orderNumber": "ord-6w9fnjmt", "email": "Guest@Example.com" }
// response: status only, no address, items or payment data
{ "order": { "orderNumber": "ORD-6W9FNJMT", "status": "PENDING_PAYMENT", "createdAt": "…", "updatedAt": "…" } }
```

#### Admin: /admin/orders (ADMIN role)
- `GET /admin/orders?status=PAID&needsReview=true&email=a@b.co&page=1&limit=50` → summaries with `id`, `email`, `isGuest` and `needsReview`.
- `GET /admin/orders/:orderNumber` → the full order plus `id`, `userId`, `needsReview`, `reviewReason` and `history[] = {fromStatus, toStatus, actor, actorUserId, note, at}`.
- `POST /admin/orders/:orderNumber/status` with `{ "status": "FULFILLED", "note": "UPS 1Z999…" }` → the updated admin view.

## 5. Errors

| Status | Code | When |
|---|---|---|
| 400 | `VALIDATION_FAILED` | Bad address, email, phone or country; unknown field; guest without email (`path: "email"`); admin status other than FULFILLED, DELIVERED or CANCELLED |
| 400 | `IDEMPOTENCY_KEY_REQUIRED` / `IDEMPOTENCY_KEY_INVALID` | Missing or malformed header |
| 401 | `UNAUTHORIZED` / `TOKEN_EXPIRED` | `GET /orders` without a token; an invalid token anywhere |
| 403 | `FORBIDDEN` | Missing CSRF header or foreign origin; a non-admin on `/admin/orders` |
| 404 | `ORDER_NOT_FOUND` | Unknown order, someone else's order, or a lookup with the wrong email |
| 409 | `INSUFFICIENT_STOCK` | Not enough stock for one or more lines (`details.items[]`); nothing was created |
| 409 | `PRICE_CHANGED` | `expectedTotalCents` differs from the current total |
| 409 | `INVALID_STATE_TRANSITION` | e.g. cancel a paid order; deliver before fulfil (`details: {from, to}`) |
| 409 | `ORDER_NEEDS_REVIEW` | Fulfilling a flagged order |
| 409 | `REQUEST_IN_PROGRESS` | Same key while the first request is still running |
| 422 | `CART_EMPTY` | No cart or no items |
| 422 | `IDEMPOTENCY_KEY_REUSED` | Same key, different body |
| 429 | `RATE_LIMITED` | Checkout: 10 / min per buyer, 30 / min per IP. Lookup: 5 / 15 min per IP. Both fail closed (503) if Redis is down |

## 6. Tests

**Unit, `orders-rules.test.ts` (19):**
- **State machine:** exactly the nine allowed moves; final states have no way out; an unpaid order cannot skip payment.
- **Order numbers:** format, no look-alike characters, no repeats in 10,000 draws.
- **Totals:** shipping and tax, including 1999 × 8.25 % → 165 and exact half-cent rounding.
- **Idempotency helpers:** key validation; canonical JSON hashing is independent of key order.
- **Checkout schema:** normalisation (email, country, empty optional fields); rejects a bad country, postcode, name, email or phone, and unknown fields; order numbers are upper-cased; admin target statuses.
- **`canView`:** owner, other customer, guest secret, wrong secret.
- **Expiry loop:** batching, counts only real expiries, stops on shutdown.

**Integration, `orders.test.ts` (18, real Postgres and Redis, fake clock):**

| Test | Proves |
|---|---|
| Guest checkout | Totals, snapshot, label, 15-minute reservation, cookie path and flags, stock reserved, cart emptied, only the secret's holder can view, only the hash is stored |
| Guest preconditions | Email required, empty cart, missing key, missing CSRF header; no order created |
| Customer checkout | Account email used, own list only, others get 404, 401 without a token |
| Snapshot | A later product rename and price change do not change the order |
| Short stock | 409 with details, nothing created or reserved, the same key works after fixing the cart |
| Price guard | 409 `PRICE_CHANGED`, nothing reserved; the correct total succeeds |
| Retry | Same key → same order, replay header, stock reserved once; changed body → 422 |
| Simultaneous submits | 5 parallel requests with one key → exactly one order |
| Guest retry | New access secret; the old one stops working |
| Overselling | 10 guests, 3 units → 3 orders |
| Cancel | Stock released; second cancel 409; another customer gets 404 |
| Expiry job | Only expired unpaid orders; fresh ones kept; `CAPTURING` never expired and keeps its stock |
| Cancel vs expiry race | Exactly one wins, stock released once (5 rounds) |
| Payment port | capture → paid commits the sale (SALE movement); deliver-before-fulfil is a 409; fulfil and deliver write admin history; a delivered order cannot be refunded |
| Capture timing | Refused after the reservation ends; a declined capture can be retried |
| Refund and review | Refund restocks; a flagged order cannot be fulfilled |
| Admin | Filters, detail with actors, PAID refused (400), customer 403, admin cancel releases stock |
| Lookup | Status-only keys; wrong email 404; 6th attempt 429 |

**Integration, `idempotency.test.ts` (5):** new key / running duplicate (409) / replay after completion; same key with a different body (422); stale `IN_PROGRESS` key taken over exactly once by 3 simultaneous retries; `abandon` frees a running key but never a completed one; a rolled-back business transaction leaves the key `IN_PROGRESS` (the completion rolls back with it).

**Mistakes the tests caught during development (fixed):**
1. The first history row and the order's `created_at` used the database clock while later rows used the app clock, so a timeline could appear out of order. All order timestamps now come from the app clock.
2. `markPaid` first accepted `PENDING_PAYMENT`, which the state machine forbids; the transition guard threw. It now accepts only `CAPTURING`, so paid stock can never be released by the expiry job.
3. (Test-only) `request_hash` is `CHAR(64)`, so Postgres pads a short value with spaces; the idempotency tests now use 64-character hashes like the real SHA-256 values.

## 7. Verification

| Check | Result |
|---|---|
| `vitest --project unit` | 195 / 195 |
| `vitest --project integration` | 118 / 118 |
| `tsc --noEmit` | 0 errors |
| `eslint .` | 0 problems |
| Dev server smoke test (guest) | Checkout 201 (MUG-STONE × 2: 2998 + 500 shipping + 0 tax = 3498); cookie scoped to `/api/v1/orders/ORD-6W9FNJMT`; stock 60/0 → 60/2; replay with the same key → 201 `Idempotent-Replayed: true`, same order; view with cookie 200, without 404; lookup returns status only; cancel → `CANCELLED`, stock back to 60/0. Smoke order, cart and key deleted afterwards. |

## 8. Trade-offs

| Decision | Benefit | Cost |
|---|---|---|
| Reserve stock at checkout, before payment | The buyer never pays for something that is gone | Unpaid orders hold stock for up to 15 minutes; checkout is rate-limited so this cannot be abused cheaply |
| Lock the order row, then check, then update (instead of one conditional UPDATE) | The history records the exact previous status, and the 409 can say what the status is | One extra statement per status change |
| Idempotency in Postgres, completed inside the order transaction | The order and the key can never disagree | One extra insert per checkout; a cleanup job (Module 0) |
| Failed requests free their idempotency key | A buyer can fix their cart and retry with the same key | A failing request is re-executed on retry (it creates nothing, so this is safe) |
| A guest retry rotates the access secret | A guest whose first response was lost can still reach their order | The secret from the lost response stops working (it never reached the browser anyway) |
| Per-order cookie paths | Each guest order's secret goes only to that order's endpoints; several guest orders do not collide | The storefront must use the canonical upper-case order number in URLs (cookie paths are case-sensitive) |
| Flat shipping and tax | Simple, predictable, testable | Real tax rules need a tax service later |
| No order-number collision retry | Simpler checkout | A collision is a 500 at about 1 in 10⁸ odds; the retry succeeds |

**Next: Module 6, PayPal payments.**
- Create a PayPal order for one of our orders, with the amount computed on the server.
- Capture through `startCapture` → PayPal → `markPaid` / `revertCapture`.
- Verify webhooks with PayPal's API and process each event only once.
- Check the captured amount against the order total, and flag the order for review if they differ.
- A reconciliation job for orders left in `CAPTURING` or with an unknown result.
- Admin refunds through `markRefunded`.
