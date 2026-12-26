# Module 7 — Admin dashboard (part 7a: API)

Status: **API complete; admin UI (part 7b) next.**

- Tests: 208 unit tests and 139 integration tests pass across all modules. 13 unit and 21 integration tests are new.
- `tsc` and `eslint` report no errors.
- A smoke test against the dev server passed. Its temporary user and that user's audit rows were deleted afterwards.

This module covers ADM-1 to ADM-4 from [01-requirements-analysis.md](01-requirements-analysis.md) and the admin row of the security table in [02-system-architecture.md](02-system-architecture.md).

Payments (Module 6) were skipped for now at the product owner's request. The dashboard reads only order data, so it needs no change when payments arrive. Until then the paid statuses can only be reached through the payment port, as the tests do.

## 1. What it does

| Requirement | How |
|---|---|
| ADM-1 KPIs | `GET /admin/dashboard/kpis`. It returns:<ul><li>revenue and order count for today, the last 7 days and the last 30 days;</li><li>order counts for every status;</li><li>the 30-day average order value;</li><li>how many orders need review;</li><li>how many variants are low on stock.</li></ul> |
| ADM-2 Low stock and top sellers | `GET /admin/dashboard/top-products?days=7\|30\|90&limit=` ranks products by units sold. The low-stock *list* already exists as `GET /admin/inventory/low-stock` (Module 3); its rule is now shared with the KPI count, so the two cannot disagree. |
| ADM-3 Management screens: users and roles | `GET /admin/users` (search, role filter, pages) and `PATCH /admin/users/:id/role`. Products, categories, inventory and orders already have admin APIs (Modules 2, 3 and 5). |
| ADM-4 Cache for 60 s | Both dashboard endpoints use Redis cache-aside with a 60-second TTL. If Redis is down, the cache is skipped and the queries run directly. |

Every route requires an access token with the `ADMIN` role, and every response is `Cache-Control: no-store`.

### What counts as revenue

- Revenue counts orders in **`PAID`, `FULFILLED` or `DELIVERED`**.
- The order's **`paid_at`** decides which window it falls in.
- `REFUNDED`, `CANCELLED`, `EXPIRED`, `PENDING_PAYMENT` and `CAPTURING` orders never count.
- Revenue is the order **total**, including shipping and tax.
- Top products is different: it ranks by **line totals**, which exclude shipping and tax, because shipping and tax belong to the order rather than to a product.

### Assumptions (new in this module)

- **A-M7-1 "Today" means today in the store's time zone.** That zone is `STORE_TIMEZONE` (default `UTC`; it is checked at startup with `Intl.DateTimeFormat`). The 7-day and 30-day windows are rolling: now minus N days. A calendar-day window would make "last 7 days" jump at midnight.
- **A-M7-2 Top-products windows are only 7, 30 or 90 days.** A free number would let a client create unlimited cache keys and expensive scans.
- **A-M7-3 Top products shows each product's current name and slug.** Products are never hard-deleted, so a renamed product shows its new name, and all its sales are grouped under one product ID.
- **A-M7-4 Roles are only `CUSTOMER` and `ADMIN`.** There are no finer permissions in v1.
- **A-M7-5 You cannot change your own role, and the last admin cannot be demoted.** These rules prevent an accidental lockout. To step down, another admin has to demote you.
- **A-M7-6 Demotion revokes every refresh token of that user.** Their current access token still says `ADMIN` until it expires (at most 15 minutes). Ending the session at once would need a per-request database or Redis check on every admin call. That is a deliberate trade-off (see §8).
- **A-M7-7 The audit IP is `req.ip`.** Behind a proxy this is correct only if Express's `trust proxy` is set to match the deployment (Module 0 `TRUST_PROXY`).

## 2. Folder structure (new and changed)

```
apps/api/src/
├─ config/env.ts                         + STORE_TIMEZONE
├─ container.ts                          wires DashboardService, UsersAdminService, admin router
└─ modules/
   ├─ admin/                             NEW
   │  ├─ admin.types.ts                  DashboardKpis, RevenueWindow, TopProduct(s)
   │  ├─ admin.schemas.ts                zod: top-products query, user list query, role change
   │  ├─ admin.controller.ts
   │  ├─ admin.routes.ts                 /dashboard/*, /users/* (authenticate + requireRole ADMIN + no-store)
   │  ├─ dashboard.repository.ts         revenue CTE, status counts, needs-review, top products (tagged $queryRaw)
   │  ├─ dashboard.service.ts            cache-aside 60 s, fills missing statuses, average order value
   │  ├─ audit.repository.ts             append-only audit_log writer (same transaction as the change)
   │  ├─ users-admin.service.ts          list users, changeRole with locking rules
   │  └─ index.ts
   ├─ inventory/
   │  ├─ inventory.repository.ts         LOW_STOCK_CONDITION shared by listLowStock and countLowStock
   │  └─ inventory-admin.service.ts      + countLowStock()
   └─ users/
      ├─ users.types.ts                  + UserSummary (no password hash, no counters)
      └─ users.repository.ts             + search(), lockAdmins(), setRole()
apps/api/test/
├─ unit/admin-rules.test.ts              NEW (13)
└─ integration/admin.test.ts             NEW (21)
```

Module boundaries:
- The admin module reads orders through its own reporting repository, which uses only SQL and Prisma.
- It reaches the inventory module only through a `{ countLowStock() }` port.
- It reaches the auth module only through a `{ revokeAllForUser() }` port.
- It reaches the users module through the four repository methods it needs.

## 3. Concurrency and consistency

**Demoting the last admin.**
- The risk: admins A and B demote each other at the same moment. Each request sees two admins and allows its demotion, so the store is left with none.
- The fix: `changeRole` first runs `SELECT id FROM users WHERE role='ADMIN' ORDER BY id FOR UPDATE`, which locks every admin row in a fixed order. The second request waits, re-reads, sees one admin and gets 409 `LAST_ADMIN`.
- Proof the test works: with the `FOR UPDATE` removed, the race test fails with both requests returning 200. With it, exactly one request returns 200.

**One transaction per role change.** The role update, the refresh-token revocation and the audit row are written in one transaction. There is never a role change without its audit entry, or the other way round.

**Dashboard staleness.**
- Figures can be up to 60 seconds old. Writes do not invalidate the cache; this is a deliberate trade-off.
- Checkout and payments therefore do no cache work.
- `generatedAt` in every response tells the UI how old the numbers are.

**Money arithmetic.** Sums are computed in Postgres as `bigint`, so they cannot overflow, and are converted to JS numbers. That conversion is exact up to 2⁵³ cents, which is about 90 trillion dollars.

## 4. API reference

All paths are under `/api/v1/admin` and need `Authorization: Bearer <admin access token>`.

#### GET /dashboard/kpis → 200

```http
GET /api/v1/admin/dashboard/kpis
Authorization: Bearer eyJ...
```

```json
{
  "kpis": {
    "generatedAt": "2026-06-15T12:00:00.000Z",
    "timezone": "America/New_York",
    "revenue": {
      "today":      { "orderCount": 1, "revenueCents": 1500 },
      "last7Days":  { "orderCount": 3, "revenueCents": 7500 },
      "last30Days": { "orderCount": 4, "revenueCents": 12000 }
    },
    "averageOrderValueCents": 3000,
    "ordersByStatus": {
      "PENDING_PAYMENT": 1, "CAPTURING": 0, "PAID": 3, "FULFILLED": 1,
      "DELIVERED": 1, "CANCELLED": 1, "EXPIRED": 0, "REFUNDED": 1
    },
    "needsReviewCount": 0,
    "lowStockCount": 2
  }
}
```

- `averageOrderValueCents` is `null` when there were no sales in 30 days. It is never `0` or `NaN`.
- Every status is always present; statuses with no orders show `0`.

#### GET /dashboard/top-products?days=30&limit=10 → 200

- `days`: `7`, `30` (default) or `90`.
- `limit`: 1–50 (default 10).
- Products are sorted by units sold, then by revenue, then by product ID.

```json
{
  "generatedAt": "2026-06-15T12:00:00.000Z",
  "days": 30,
  "items": [
    { "productId": "0197…", "productName": "Classic Tee", "productSlug": "classic-tee", "unitsSold": 5, "revenueCents": 5000 }
  ]
}
```

#### GET /admin/users?q=ada&role=ADMIN&page=1&limit=50 → 200

- `q`: 1–100 characters. It matches part of the email or name, ignoring case.
- `%` and `_` in `q` are matched literally (they are escaped before the `LIKE`).
- The list is sorted newest first.

```json
{
  "items": [
    { "id": "0197…", "email": "ada@example.com", "name": "Ada Lovelace", "role": "CUSTOMER",
      "createdAt": "2026-06-01T09:30:00.000Z", "lockedUntil": null }
  ],
  "page": 1,
  "limit": 50,
  "hasMore": false
}
```

The password hash and the failed-login counter are never selected.

#### PATCH /admin/users/:id/role → 200

```http
PATCH /api/v1/admin/users/0197…/role
Authorization: Bearer eyJ...
Content-Type: application/json

{ "role": "ADMIN" }
```

```json
{ "user": { "id": "0197…", "email": "ada@example.com", "name": "Ada Lovelace", "role": "ADMIN",
            "createdAt": "2026-06-01T09:30:00.000Z", "lockedUntil": null } }
```

- **Promotion** writes an `audit_log` row:
  - `action = "user.role_change"`;
  - `before = {"role":"CUSTOMER"}`, `after = {"role":"ADMIN"}`;
  - the actor's user ID and IP.
- **Demotion** writes the same kind of row, and also revokes all of the user's refresh tokens.
- **Same role:** setting the role the user already has returns 200 and changes nothing (no audit row).

**No CSRF header needed.** These routes authenticate only with the `Authorization` header, never a cookie. A cross-site page cannot make the browser attach that header, so the CSRF check used by the cookie routes (cart, checkout) is not needed here.

## 5. Errors

| Status | Code | When |
|---|---|---|
| 400 | `VALIDATION_FAILED` | `days` not 7/30/90, `limit` out of range, unknown `role`, `:id` not a UUID, extra body fields |
| 401 | `UNAUTHORIZED` | Missing, invalid or expired access token |
| 403 | `FORBIDDEN` | Signed in, but not an admin |
| 404 | `USER_NOT_FOUND` | Role change for a user that does not exist |
| 409 | `CANNOT_CHANGE_OWN_ROLE` | An admin tried to change their own role |
| 409 | `LAST_ADMIN` | The change would leave the store without an admin |
| 429 | `RATE_LIMITED` | Global API limit (Module 0) |

All errors use the standard `{ "error": { "code", "message", "details?", "requestId" } }` shape.

## 6. Tests

**Unit, `admin-rules.test.ts` (13):**
- **KPIs:** every status is filled in, with missing ones as 0. The average order value is rounded, and is `null` with no sales.
- **Inputs:** the revenue query receives the store time zone and the clock's `now`.
- **Cache:** cache keys and the 60-second TTL; the top-products window is exactly `[now - days, now]`.
- **`changeRole`:**
  - promotion writes an audit entry and revokes nothing;
  - demotion revokes sessions;
  - the user's own role → 409;
  - last admin → 409 with nothing written;
  - same role → no-op;
  - unknown user → 404.
- **Schemas:** defaults, the allowed windows, trimming, strict body, UUID.

**Integration, `admin.test.ts` (21, real Postgres and Redis, fake clock, `STORE_TIMEZONE=America/New_York`):**

| Test | Proves |
|---|---|
| Access (4 routes) | 401 without a token, 403 for a customer |
| `no-store` | Admin responses are not cached by browsers |
| Revenue windows | Store-local "today"; rolling 7 and 30 days; refunded, cancelled and unpaid orders excluded; status counts |
| Local midnight | 03:59:59.999 UTC is yesterday in New York and 04:00 UTC is today |
| Review and low stock | `needsReviewCount` and `lowStockCount` from real rows |
| No sales | Average is `null` |
| Real paid path | An order taken through checkout → `startCapture` → `markPaid` appears in today's revenue |
| Cache | A second call within 60 s returns the old figures; the Redis TTL is in (0, 60]; after expiry the new order appears |
| Top products | Units across variants and orders; tie broken by revenue; refunded and out-of-window sales excluded; `limit` |
| Bad window | `days=14` → 400 |
| User search | Email and name, ignoring case; role filter; pages and `hasMore`; only the six public fields |
| LIKE escaping | `a_b` and `100%` match literally |
| Promotion | Role saved; audit row with actor, before/after and IP |
| Demotion | All of the demoted user's refresh tokens revoked; other users' tokens untouched |
| Own role | 409 `CANNOT_CHANGE_OWN_ROLE` |
| Last admin | A just-demoted admin, whose token is still valid, cannot demote the last admin |
| Mutual demotion race | Two admins demoting each other at once: exactly one 200, one 409, one admin left, one audit row |
| Edge cases | Same role is a no-op with no audit row; unknown user 404; bad UUID 400; unknown role 400 |

**Mistakes the tests caught during development (fixed):**

1. **Test fake (unit).** The fake user repository returned the same object that `setRole` then changed, so the audit entry recorded "before" as the new role. Prisma returns a fresh copy, so the service was correct; the fake now returns copies too.
2. **Test types.** `vi.fn` dropped the generic type of `CachePort.getOrSet`, so tsc rejected the test. The test now uses a small recording cache instead.
3. **Test fixture (integration).** SKUs are unique across products, so the fixture now prefixes them with the product name.

## 7. Verification

| Check | Result |
|---|---|
| `vitest --project unit` | 208 / 208 |
| `vitest --project integration` | 139 / 139 |
| `tsc --noEmit` | 0 errors |
| `eslint .` | 0 problems |
| Race test without the lock | Fails as expected (`[200, 200]`), which shows the test catches the problem. The lock was restored. |

**Dev server smoke test (seed admin, credentials read from `.env` and not printed):**
- KPIs: 200 with `Cache-Control: no-store`. The dev database has no paid orders, so revenue is 0, the average is `null`, and 3 variants are low on stock.
- Top products: 200 with an empty list.
- `days=14` → 400; no token → 401.
- A temporary user was registered, found by search (with exactly the six public fields), promoted, then demoted:
  - active refresh tokens went from 1 to 0;
  - the audit rows read `CUSTOMER->ADMIN, ADMIN->CUSTOMER`.
- A self role change → `CANNOT_CHANGE_OWN_ROLE`.
- The temporary user and its audit rows were deleted afterwards.

## 8. Trade-offs

| Decision | Benefit | Cost |
|---|---|---|
| 60-second cache without invalidation | Checkout and payment do no cache work; the dashboard is cheap to refresh | Numbers can be up to a minute old (`generatedAt` shows it) |
| Revenue queried live from `orders` (no summary table) | Always consistent with orders; no extra write path | One scan per minute over the last 30 days. An index on `paid_at`, or a daily summary table, is needed once order volume is large |
| Rolling 7- and 30-day windows | No jump at midnight | They do not match calendar weeks or months; calendar reports would be a separate feature |
| Lock all admin rows for a role change | The last-admin rule holds under concurrency | Role changes run one at a time; that is negligible for something done rarely |
| Revoke refresh tokens on demotion, not access tokens | No database or Redis check on every request | A demoted admin keeps admin access for up to 15 minutes. If that is not acceptable, add a per-user "token version" check to `requireRole("ADMIN")` |
| Only role changes are audited in this module | The most sensitive change is recorded in the same transaction | Catalog edits are not yet in `audit_log`. Stock changes are already recorded as `inventory_movements`, and order status changes in `order_status_history`, each with the admin's ID. Catalog audit entries are a follow-up |

**Next: part 7b, the admin UI**
- A Next.js app in `apps/web`, which the storefront (Module 8) will share.
- Screens:
  - sign-in;
  - dashboard: KPIs, top products, low stock;
  - products and variants;
  - inventory adjustments;
  - orders: list, detail, status changes;
  - users and roles.
