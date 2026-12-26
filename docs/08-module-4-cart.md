# Module 4 — Cart (guest and customer carts, stock limits, merge at sign-in)

Status: **complete**. 176 unit tests and 95 integration tests pass across all modules (15 unit and 13 integration tests are new). `tsc` and `eslint` report no errors. A smoke test against the dev server passed; the carts it created were deleted afterwards.

This module covers CART-1..CART-5 from [01-requirements-analysis.md](01-requirements-analysis.md) and the guest-identity design in [02-system-architecture.md](02-system-architecture.md).

## 1. What it does

| Requirement | How |
|---|---|
| CART-1 Add, update, remove, clear; one cart per customer or guest token | `/api/v1/cart` routes. A customer's cart is keyed by `user_id` (unique). A guest's cart is keyed by the SHA-256 of a random `cart_token` cookie (unique). A database CHECK makes every cart have exactly one owner. |
| CART-2 Store only variant IDs and quantities; re-read prices and availability | `cart_items` holds `(variant_id, quantity)`. Every response rebuilds the cart from current product data and **live** stock. The request schema rejects unknown fields, so a client cannot send a price. |
| CART-3 Limit to available stock, with a warning | Add and update set `min(requested, available, 99)` and return a `QUANTITY_LIMITED` warning. Zero available gives 409 `INSUFFICIENT_STOCK`. |
| CART-4 Merge the guest cart at sign-in | On the first cart request that carries **both** an access token and a guest cookie: sum, limit to stock, delete the guest cart, clear the cookie, and return warnings. |
| CART-5 Delete guest carts untouched for 30 days | `cleanup-guest-carts` job (daily, worker), in batches of 1,000 with `FOR UPDATE SKIP LOCKED`. |

A cart **never holds stock**. Stock is reserved only at checkout (Module 5), so an abandoned cart cannot block other buyers.

### Assumptions (new in this module)

- **A-M4-1 Merge timing.** The merge runs on the first cart request after sign-in or registration (the storefront loads the cart right after login), not inside `/auth/login`. This keeps the auth module free of cart code and covers registration too. The result is the same for the shopper.
- **A-M4-2 Merge rules.** Quantities are summed and limited to stock and 99. A line the customer **already had** is never reduced by a merge; if stock has dropped, the view flags it instead. Guest lines that are no longer for sale, sold out, or beyond the line limit are dropped, each with an `ITEM_REMOVED` warning.
- **A-M4-3 Limits.** At most 99 per line (also a database CHECK) and 50 different items per cart (`CART_FULL`). Both keep each view and checkout bounded.
- **A-M4-4 Viewing does not create a cart.** A guest gets a cart and cookie only on the first add, so crawlers and window-shoppers create no rows.
- **A-M4-5 Exact stock is shown only when it matters.** A line gets `availableQuantity` only when stock no longer covers its quantity. The CART-3 limit already reveals the number in that case. Other lines show only `status`.
- **A-M4-6 Removing an item that is not in the cart** returns 200 with the cart (idempotent DELETE). Updating one returns 404 `CART_ITEM_NOT_FOUND`.

## 2. Folder structure (new and changed)

```
apps/api/src/
├── config/env.ts                          # + RATE_LIMIT_CART_MAX (120), RATE_LIMIT_CART_WINDOW_MS (60000)
├── container.ts                           # wires the cart; mounts /cart; adds the cleanup job
├── jobs/cleanup-guest-carts.job.ts        # NEW: CART-5
└── modules/cart/                          # NEW
    ├── index.ts
    ├── cart.types.ts                      # CartOwner, CookieInstruction, CartView, CartWarning…
    ├── cart.errors.ts                     # VARIANT_UNAVAILABLE 422, CART_FULL 422
    ├── cart.schemas.ts                    # zod; limits 99 per line / 50 lines
    ├── cart.repository.ts                 # carts, lines, product details, cleanup
    ├── cart.service.ts                    # CartService + pure buildCartView / planMerge
    ├── cart.controller.ts                 # owner from token/cookie; sets or clears cart_token
    └── cart.routes.ts                     # optional auth, CSRF + rate limit on writes, no-store
apps/api/test/
├── unit/cart-rules.test.ts                # NEW: view, merge rules, schemas, cleanup batching
└── integration/cart.test.ts               # NEW: HTTP, cookies, CSRF, merge, concurrency, cleanup
.env.example, docs/02-system-architecture.md   # cart rate limit
```

Dependencies: `cart → inventory` (only `getAvailable`, through a small `StockReader` port) and `cart → auth` (`optionalAuthenticate`). Product data is read by the cart repository directly, because the view needs a join that the catalog's public API does not offer.

## 3. Guest identity and security

| Concern | Design |
|---|---|
| Cookie | `cart_token`: 32 random bytes (base64url), `HttpOnly; Secure; SameSite=Lax; Path=/api/v1; Max-Age=30 days`, re-sent on every write (sliding lifetime, matching the cleanup job) |
| Storage | Only `sha256(token)` is stored, so a database leak gives no usable cart tokens |
| Malformed or unknown cookie | Ignored, and the response clears it; the next write issues a fresh token |
| Why `Lax`, not `Strict` | A shopper who arrives from a link, ad or e-mail still sees their cart |
| CSRF | Every write needs `X-Requested-With` and, when the browser sends `Origin`, the shop's origin (the same middleware as the refresh endpoint). A cross-site form or `fetch` is refused with 403 |
| Merge abuse | A merge needs a valid access token **and** the cookie, which together only exist in the shopper's own browser. A merge on `GET /cart` cannot be triggered cross-site, because another site cannot add the `Authorization` header |
| Caching | `Cache-Control: no-store` on every cart response (personal data) |
| Rate limit | Writes: 120 / min per IP, fail open (architecture §11) |

## 4. Concurrency

| Situation | Protection | Tested |
|---|---|---|
| Two tabs or a double click change the same cart | Every write locks the cart row first (`UPDATE … RETURNING` for guests; `INSERT … ON CONFLICT DO UPDATE` for customers), so writes apply one after another | 10 parallel adds → quantity 10 |
| First requests of a new customer race to create the cart | Prisma `upsert` runs as a native `INSERT … ON CONFLICT` (one unique field in `where`, no nested writes), so exactly one cart is created | 10 parallel first adds → 1 cart |
| Several requests right after sign-in all try to merge | Lock order is always user cart → guest cart. The first merge deletes the guest cart; the others find nothing to merge | 8 parallel GETs → merged once |
| Stock changes between add and checkout | Not prevented, by design: the cart only reads stock. The view flags the line and checkout reserves atomically (Module 5) | Flag shown after an admin adjustment |

## 5. API reference

All routes are under `/api/v1` and work for guests (cookie) and customers (`Authorization: Bearer …`). Every response has the same shape: `{ "cart": CartView, "warnings": CartWarning[] }`. Writes need the header `X-Requested-With: XMLHttpRequest`.

#### GET /cart → 200
```json
{
  "cart": {
    "items": [{
      "variantId": "01a288c3-…", "productId": "01a288c3-…", "productSlug": "classic-tee", "productName": "Classic Tee",
      "sku": "TEE-BLK-S", "options": [{ "name": "Size", "value": "S" }, { "name": "Colour", "value": "Black" }],
      "image": { "url": "/images/products/classic-tee.jpg", "alt": "Classic Tee" },
      "unitPriceCents": 1999, "compareAtPriceCents": null, "quantity": 2, "lineTotalCents": 3998, "status": "OK"
    }],
    "itemCount": 2, "subtotalCents": 3998, "currency": "USD", "canCheckout": true
  },
  "warnings": []
}
```
`status` is `OK`, `INSUFFICIENT_STOCK` (with `availableQuantity`) or `UNAVAILABLE` (no longer for sale; left out of `subtotalCents`). `canCheckout` is true only when the cart has items and every line is `OK`.

#### POST /cart/items → 200
```json
// request
{ "variantId": "01a288c3-…", "quantity": 99 }
// response (stock was 25): first add for a guest also sends Set-Cookie: cart_token=…
{ "cart": { "items": [{ "sku": "TEE-BLK-S", "quantity": 25, … }], "itemCount": 25, … },
  "warnings": [{ "code": "QUANTITY_LIMITED", "variantId": "01a288c3-…", "requested": 99, "quantity": 25,
                 "message": "Only 25 can be added for this item; the quantity was reduced." }] }
```
`quantity` defaults to 1 and is added to any quantity already in the cart.

#### PATCH /cart/items/:variantId → 200
`{ "quantity": 3 }` sets the line's quantity (1–99), limited to stock in the same way.

#### DELETE /cart/items/:variantId → 200, DELETE /cart → 200
Both return the updated cart.

#### Merge result (first GET /cart after sign-in, guest cookie still present)
```json
{ "cart": { … },
  "warnings": [
    { "code": "QUANTITY_LIMITED", "variantId": "…", "requested": 3, "quantity": 2, "message": "…" },
    { "code": "ITEM_REMOVED", "variantId": "…", "reason": "OUT_OF_STOCK", "message": "An item from your guest cart is sold out." } ] }
```
The response also has `Set-Cookie: cart_token=; Expires=Thu, 01 Jan 1970 …` to clear the cookie. `reason` is `UNAVAILABLE`, `OUT_OF_STOCK` or `CART_FULL`.

## 6. Errors

| Status | Code | When |
|---|---|---|
| 400 | `VALIDATION_FAILED` | Bad ID, quantity outside 1–99 or not an integer, unknown field (e.g. `priceCents`) |
| 401 | `TOKEN_EXPIRED` / `INVALID_TOKEN` | An `Authorization` header that is present but invalid. The request does not silently fall back to the guest cart; the client should refresh |
| 403 | `FORBIDDEN` | Write without `X-Requested-With`, or from another origin |
| 404 | `VARIANT_NOT_FOUND` | Adding an unknown variant |
| 404 | `CART_ITEM_NOT_FOUND` | Updating a line that is not in the cart |
| 409 | `INSUFFICIENT_STOCK` | Nothing available to add; `details.items[]` as in Module 3 |
| 422 | `VARIANT_UNAVAILABLE` | Inactive variant, or hidden or deleted product |
| 422 | `CART_FULL` | A 51st different item |
| 429 | `RATE_LIMITED` | Over 120 writes per minute from one IP |

## 7. Tests

**Unit, `cart-rules.test.ts`:**
- `buildCartView`: totals, item count, the subtotal leaves out unavailable lines, `availableQuantity` appears only on short lines, an empty cart cannot be checked out.
- `planMerge`: sums limited to stock; the user's own line is never reduced; unavailable, sold-out and over-the-limit guest lines are dropped with warnings; the 99 cap.
- Schemas: quantity defaults to 1, IDs are lower-cased, quantities 0, −1, 100, 1.5 and "2" are rejected, a client price is rejected.
- Cleanup job: 30-day cutoff, batches until a short one.

**Integration, `cart.test.ts`:**

| Test | Proves |
|---|---|
| View without a cart | Empty cart, no cookie, no row, `no-store` |
| First add (guest) | Cookie flags (HttpOnly, Secure, Lax, Path, 30 days); only the hash is stored; prices come from the database |
| CSRF | No header → 403; foreign Origin → 403; no cart created |
| Stale or garbage cookie | Cleared on view; replaced on write |
| Repeated adds | Summed, limited to stock with `QUANTITY_LIMITED` |
| Refusals | Sold out 409, unknown 404, inactive 422, client price 400 |
| Update / remove / clear | Limits on update, 404 for a missing line, idempotent remove |
| 50-line limit | 51st item → 422 `CART_FULL`; adding to an existing line still works |
| Fresh data (CART-2) | Admin price change and stock adjustment show up at once; a hidden product turns `UNAVAILABLE` |
| Merge (CART-4) | Summed and limited, guest cart deleted, cookie cleared, replaying the old cookie changes nothing |
| Parallel merge | 8 concurrent requests merge once |
| Parallel adds | 10 concurrent first adds → one cart, quantity 10 |
| Cleanup (CART-5) | Old guest cart deleted; fresh guest cart and customer cart kept |

## 8. Verification

| Check | Result |
|---|---|
| `vitest --project unit` | 176 / 176 |
| `vitest --project integration` | 95 / 95 |
| `tsc --noEmit` | 0 errors |
| `eslint .` | 0 problems |
| Dev server smoke test | Guest adds 99 of TEE-BLK-S → limited to 25 with a warning, cookie `HttpOnly; Secure; SameSite=Lax; Path=/api/v1; Max-Age=2592000`; guest GET → 25; write without CSRF header → 403; seed admin signs in and GETs with the cookie → merged (25 items), cookie cleared; the old cookie alone is cleared. The two carts were then deleted (dev database: 0 carts). |

## 9. Trade-offs

| Decision | Benefit | Cost |
|---|---|---|
| Server-side carts for guests too | One code path; checkout and the chat assistant (Module 9) can read any cart; carts survive page reloads | A database row per guest who adds something (cleaned up after 30 days) |
| Merge on the first cart request, not in `/auth/login` | Auth stays independent; covers registration | A `GET` can write (only with the user's own token and cookie) |
| Cart does not reserve stock | Abandoned carts never block buyers; no expiry needed | The view can say "only 2 left" at checkout time; checkout is the real check |
| Lock the cart row on every write | Simple and correct; no lost updates | Writes to one cart run one at a time (a shopper's cart is never busy) |
| Two queries per view (product data, live stock) | Inventory stays the single owner of "available" | One extra round trip |
| The "for sale" rule (variant active, product active and not deleted) appears in both the cart and inventory SQL | Each query stays a single statement | Both must change together if the rule changes; covered by tests in both modules |
| Line limit 50, quantity limit 99 | Bounded work per request | Very large B2B orders would need a different flow |

**Next: Module 5, orders.** Checkout from the cart (guest e-mail or customer), atomic reservation through `InventoryService.reserve`, the order state machine, guest order access, idempotency keys, and the reservation-expiry job.
