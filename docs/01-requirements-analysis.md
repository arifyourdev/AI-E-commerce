# Step 1 — Requirements Analysis

Status: **Approved, revision 2** · Date: 2026-12-18

**Revision 2: your answers to the open questions**
| Question | Your answer | Effect |
|---|---|---|
| Frontend | Next.js | A2 confirmed |
| Backend | Node.js for the main API, **Python for the AI chat** | New A16: a separate Python (FastAPI) chat service |
| Payments | **PayPal** | A7, M6 and §5.2 rewritten for PayPal |
| Guest checkout | **Yes** | A12, M4, M5 and M8 updated |
| Product variants | **Yes, in v1** | New PROD-6; inventory, cart and order lines now work per **variant** |

---

## 1. Technology decisions and assumptions

The brief leaves several choices open. I made each one below so later steps have a fixed base.

| # | Area | Decision | Why | Trade-off |
|---|------|----------|-----|-----------|
| A1 | Backend language | **Node.js 24 LTS + Express 5 + TypeScript 6** (changed from Node 22 in module 0) (not Python) | One language across the stack, shared types and validation schemas between frontend and backend | Python/FastAPI has stronger built-in validation and async docs; Express needs more wiring by hand (validation, error middleware) |
| A2 | Frontend | **Next.js (App Router) + React + TypeScript** | I read "React.js/Nest" as Next.js. Product and category pages need server rendering for SEO | More complex than a Vite SPA. If you meant NestJS, that is a backend framework and would replace Express |
| A3 | Data access | **Prisma** for schema, migrations and typed CRUD; parameterized `$queryRaw` for locking queries | Type safety; migrations are versioned | Prisma hides SQL, so inventory locking has to be written as raw SQL (still parameterized) |
| A4 | Validation | **Zod**, with schemas shared by frontend and backend | One source of truth for input rules | Runtime cost is small |
| A5 | Passwords | **bcrypt** (cost 12) | Mature and widely audited | Argon2id resists GPU attacks better but needs native builds, which are harder on Windows |
| A6 | Tokens | Short-lived **access JWT (15 min, RS256)** + **refresh token (7 days, rotated, stored hashed in DB)** in an httpOnly cookie | Stolen access tokens expire quickly; refresh tokens can be revoked. **RS256** lets the Python chat service verify tokens with the public key, without being able to create them | More moving parts than a single long-lived JWT; key pair management |
| A7 | Payments | **PayPal Checkout (Orders API v2)**, sandbox first, called over REST with `fetch` (no SDK) | Your choice. The documented REST API avoids depending on a fast-changing Node SDK. The flow separates **approve** from **capture**, so the server can re-check stock before any money moves | Two server calls per payment (create + capture). Webhook verification needs an extra API call. Hidden behind a `PaymentProvider` interface |
| A8 | Redis client | **ioredis** | Stable; supports Lua scripts and clusters | — |
| A9 | Rate limiting | **express-rate-limit** + **rate-limit-redis** store | Limits are shared across API instances | Adds a Redis round-trip to each request |
| A10 | Chatbot LLM | **OpenAI** through the official Python SDK (`openai`), model `gpt-5.4-mini` (configurable via `OPENAI_MODEL`), with tools that look up real catalog and order data (changed in Module 9 at the product owner's request; originally the Claude API, see [13-module-9-chat.md](13-module-9-chat.md)) | Answers come from live data, so the bot does not invent prices or stock | Costs money per message and adds latency; needs its own rate limit |
| A11 | Currency | **One currency (USD)**, money stored as **integer cents** | Avoids floating-point rounding errors | Multi-currency is out of scope |
| A12 | Checkout | **Guest checkout is allowed.** Server-side carts for guests and customers: a guest cart is identified by a random token in an httpOnly cookie and merged into the user's cart at login. Guests give their email at checkout | Your choice: more sales | Guest orders need their own access control (§3 M5) and are a bigger fraud risk |
| A13 | Tax / shipping | Flat shipping fee and a configurable flat tax rate | Keeps v1 small | Real tax needs a tax-calculation service |
| A14 | Deployment | Docker Compose for local dev (API, web, Postgres 16, Redis 7); the API is stateless so it can scale horizontally | Same setup on every machine | Kubernetes and IaC are out of scope for now |
| A15 | Repo layout | Monorepo: `apps/api` (Node), `apps/web` (Next.js), `apps/chat` (Python), `packages/shared` (TS types and schemas); npm workspaces for the TS apps | Shared types and schemas | Slightly more tooling setup; the Python app manages its own dependencies |
| A16 | AI chat service | **Python 3.12 + FastAPI**, a separate service. For data it calls the Node API (never the database directly), passing on the user's JWT | Your choice. Python has the strongest AI ecosystem. Calling the API means all authorization rules live in Node | Two runtimes to build, deploy and monitor; one extra network hop for each tool call |
| A17 | Product variants | Every product has **one or more variants (SKUs)**. A product without options gets a single default variant. Price and stock live on the variant | Your choice. Treating every product the same way avoids special cases | Admin forms are more complex |

---

## 2. Actors and roles

| Role | Description | Can do |
|------|-------------|--------|
| **Guest** | Not logged in | Browse and search products, use a server-side cart, **check out as a guest**, look up a guest order (limited details), use the chatbot (product and policy questions only) |
| **Customer** | Registered user | Everything a guest can, plus a server-side cart, checkout, payment, order history, cancelling own orders, and asking the chatbot about own orders |
| **Admin** | Staff | Product, category and inventory CRUD; view and update all orders; issue refunds; dashboard metrics; manage user roles |

RBAC is enforced on the **server** through middleware such as `requireRole('ADMIN')`. Hiding things in the UI is only a convenience, not a security control. Ownership checks (a customer can only read their own orders) are a separate rule and are enforced in the service layer.

---

## 3. Functional requirements by module

Each requirement has an ID so later steps and tests can refer to it.

### M1 — Authentication and users
- **AUTH-1** Register with email, password and name. Emails are unique and case-insensitive. Password: at least 8 characters, with at least one letter and one digit.
- **AUTH-2** Log in, which returns an access token and sets the refresh cookie.
- **AUTH-3** Refresh. Each use issues a new refresh token and revokes the old one. If an old token is used again, all of that user's sessions are revoked (theft detection).
- **AUTH-4** Logout revokes the refresh token.
- **AUTH-5** `GET /me` returns the user's profile.
- **AUTH-6** Login is rate-limited per IP and per email, and accounts lock for a while after repeated failures.
- **AUTH-7** Error messages never reveal whether an email exists.
- *Out of v1:* email verification, password reset by email, OAuth and 2FA. The schema will leave room for them.

### M2 — Product management (catalog)
- **PROD-1** Admins can create, update and soft-delete products (name, slug, description, price in cents, category, images by URL, active flag).
- **PROD-2** Categories, one level deep in v1.
- **PROD-3** Public listing with pagination (cursor or limit/offset, max 100 items), filtering by category and price range, sorting by price, newest or name, and case-insensitive partial-word search on product names using a Postgres trigram index (`pg_trgm`; see 03-database-schema.md §6).
- **PROD-4** Public product detail by slug.
- **PROD-5** Listings and detail pages are cached in Redis and invalidated when a product changes.
- **PROD-6** **Variants.** A product defines option types (for example, Size and Colour). Each variant has a unique SKU, its option values, a price in cents, an optional compare-at price, and its own stock. A product's options cannot be combined into the same variant twice. Listings show a price range ("from $19").
- *Assumption:* product images are stored as URLs. File upload to S3 or another store is out of scope.

### M3 — Inventory management
- **INV-1** Each **variant** has `stock_on_hand` and `stock_reserved`. Available stock = on hand − reserved.
- **INV-2** Admins can adjust stock. Every change writes an audit row to `inventory_movements` (who, what, why, delta).
- **INV-3** **No overselling:** under any amount of concurrent load, the stock committed to orders never exceeds on-hand stock (see §5.1).
- **INV-4** Stock is reserved when checkout starts and released when payment fails, the order is cancelled, or the reservation expires after 15 minutes.
- **INV-5** Low-stock alert when available stock falls to or below a per-product threshold; shown on the admin dashboard.

### M4 — Shopping cart
- **CART-1** Add, update quantity, remove and clear items. One cart per customer, or per guest cart token.
- **CART-2** The cart stores variant IDs and quantities only. Prices and availability are **re-read on every view and at checkout**, never trusted from the client.
- **CART-3** If a requested quantity exceeds available stock, it is limited to what is available and the response includes a warning.
- **CART-4** At login, the guest cart (found by its cookie token) is merged into the user's cart by summing quantities, limited to available stock. The guest cart is then deleted.
- **CART-5** Guest carts that have not been touched for 30 days are deleted by a background job.
- *Storage decision:* carts are stored in Postgres, which is durable and needed for checkout. Redis is not used for carts. Trade-off: slightly slower than Redis, but nothing is lost if Redis restarts.

### M5 — Order management
- **ORD-1** Checkout turns the cart into an order. It copies each line's product name, variant options, SKU and price into the order at that moment, so later changes do not alter past orders. Checkout takes the contact email and shipping address (from the customer's account or entered by the guest).
- **ORD-2** Order states (finite state machine):
  `PENDING_PAYMENT → CAPTURING → PAID → FULFILLED → DELIVERED`
  `CAPTURING → PENDING_PAYMENT` (capture declined; the buyer may retry)
  `PENDING_PAYMENT → CANCELLED | EXPIRED`
  `PAID | FULFILLED → REFUNDED`  (`CAPTURING` is explained in 02-system-architecture.md §6.2)
  Invalid transitions are rejected (409).
- **ORD-3** Customers can list and view their own orders and cancel them while in `PENDING_PAYMENT`.
- **ORD-4** Admins can list and filter all orders and move them forward (for example, mark as fulfilled).
- **ORD-5** Checkout requires an `Idempotency-Key` header. Retrying with the same key returns the same order instead of creating a second one.
- **ORD-6** A background job expires unpaid orders and releases their stock.
- **ORD-7** **Guest order access.** Every order has a public order number (for example, `ORD-7KQ29XHM`), not a guessable sequence. At guest checkout the API creates a random secret (32 bytes), stores only its hash, and puts the secret in an httpOnly cookie scoped to the order endpoints. The guest can then see full order details on the confirmation page. Later lookups use **order number + email**, are rate-limited, and show **status only** (no address or payment details).
- **ORD-8** If a guest later registers with the same email, their past guest orders are **not** linked automatically, because nobody has proven they own that email. Linking needs email verification, which is out of v1.

### M6 — Payment gateway (PayPal)
- **PAY-1** For one of our orders, the API creates a **PayPal order** (`POST /v2/checkout/orders`, `intent: CAPTURE`). The amount is computed on the server, and our order ID is sent as `invoice_id`.
- **PAY-2** The buyer approves the payment in PayPal's own buttons (`@paypal/react-paypal-js`), so card and PayPal login details never reach our servers.
- **PAY-3** After approval, the browser calls our API, and **our server captures** the payment (`POST /v2/checkout/orders/{id}/capture`). Before capturing, the server checks that the order is still `PENDING_PAYMENT` and its stock is still reserved. If not, it does not capture, so no money moves.
- **PAY-4** The order is marked `PAID` **only from server-to-server results**: the capture response, or a verified `PAYMENT.CAPTURE.COMPLETED` webhook. Webhooks are verified with PayPal's `POST /v1/notifications/verify-webhook-signature`. Anything the browser says about payment is never trusted.
- **PAY-5** The captured amount and currency must match the order total. If they do not, the order is flagged for admin review and not fulfilled.
- **PAY-6** **No duplicate payment processing** (see §5.2).
- **PAY-7** Admins can issue full refunds (`POST /v2/payments/captures/{id}/refund`). Refunded stock goes back to on hand.
- **PAY-8** A reconciliation job looks for orders left in `PENDING_PAYMENT` that have a PayPal order ID, asks PayPal for the real status (`GET /v2/checkout/orders/{id}`), and fixes the order. This covers a browser that closed between approval and capture.

### M7 — Admin dashboard
- **ADM-1** KPIs: revenue (today, 7 days, 30 days), order count by status, average order value.
- **ADM-2** Low-stock list and top-selling products.
- **ADM-3** Management screens for products, categories, inventory, orders and users (roles).
- **ADM-4** KPI queries are cached in Redis for 60 seconds.

### M8 — AI chatbot (Python service)
- **BOT-1** A chat widget on every page answers questions about products ("Do you have waterproof jackets under $100 in size M?"), store policies (shipping, returns: a static FAQ document) and, **for logged-in customers only**, their own order status. Guests asking about an order are pointed to the order lookup page.
- **BOT-2** The bot's tools (`search_products`, `get_product`, `get_my_orders`, `get_order`) call the **Node REST API**, passing on the user's own access token. The API applies the same authorization as for any other request, so the bot can never see another user's orders. The chat service has **no database credentials**.
- **BOT-3** Instructions in user messages cannot widen what the bot is allowed to do, because tool access is fixed on the server for each request. The bot is read-only: it cannot place orders or change data.
- **BOT-4** Separate, stricter rate limit (for example, 20 messages per 10 minutes per user or IP). Message length and conversation history are capped.
- **BOT-5** Responses are streamed to the UI. If the LLM API fails, the user gets a polite fallback message.
- *Trade-off:* tool use over live data instead of a vector-database RAG. For a catalog of this size it is simpler and always up to date. If a large knowledge base is added later, we would add retrieval.

---

## 4. Non-functional requirements

| Category | Requirement |
|----------|-------------|
| Performance | p95 < 200 ms for cached catalog reads and < 500 ms for checkout (excluding PayPal calls), on a single instance |
| Scalability | Stateless API; sessions and rate-limit state in Redis or Postgres; horizontal scaling behind a load balancer |
| Availability | If Redis is unavailable, **cache reads fall back to the database**. Rate limiting fails open or closed per route: **auth routes fail closed** |
| Consistency | Postgres is the source of truth. Redis is only a cache, idempotency fast-path and rate-limit store |
| Error handling | Central error middleware; typed `AppError` classes; one JSON error format (below); no stack traces in production responses |
| Observability | Structured JSON logs (pino) with a request ID on every line; `/health` (liveness) and `/ready` (DB and Redis check) |
| Security | See §6 |
| Testing | Unit tests (Jest/Vitest), integration tests against real Postgres and Redis (Testcontainers or Compose), concurrency tests for overselling and double payment, and a few Playwright E2E tests for the checkout flow |

**Standard error response:**
```json
{
  "error": {
    "code": "INSUFFICIENT_STOCK",
    "message": "Only 2 units of 'Blue Mug' are available.",
    "details": [{ "productId": "…", "requested": 5, "available": 2 }],
    "requestId": "b1f3…"
  }
}
```

---

## 5. Critical correctness problems and chosen solutions

### 5.1 Preventing inventory overselling
**Problem:** two customers check out the last unit at the same moment.

**Solution:** inside the checkout transaction, reserve each line with an **atomic conditional UPDATE**:
```sql
UPDATE product_variants
SET    stock_reserved = stock_reserved + $qty
WHERE  id = $id
  AND  stock_on_hand - stock_reserved >= $qty
RETURNING id;
```
If no row is returned, the transaction is rolled back with `INSUFFICIENT_STOCK`. Postgres row-level locking makes the check and the increment one atomic step. Lines are processed **in variant-ID order** so two concurrent checkouts cannot deadlock.

| Option considered | Verdict |
|---|---|
| Read stock, check it in application code, then write | ❌ Race condition |
| `SELECT … FOR UPDATE` then UPDATE | ✅ Works, but takes two round-trips |
| **Conditional UPDATE** | ✅ **Chosen**: one statement, atomic |
| Redis `DECR` as source of truth | ❌ Two sources of truth that can drift; needs reconciliation |
| Optimistic locking (version column) | ⚠️ Works, but retries pile up on popular items |

A database `CHECK (stock_reserved <= stock_on_hand AND stock_reserved >= 0)` constraint is the last line of defence.

### 5.2 Preventing duplicate payment processing (PayPal)
There are six layers. Any one of them alone would stop most duplicates; together they cover retries, double clicks, races and duplicate webhooks.
1. **Client to API:** an `Idempotency-Key` header on checkout, create-payment and capture. The key and a hash of the request are stored with a unique constraint. A repeat with the same body returns the stored response; a repeat with a different body returns 422.
2. **One PayPal order per order:** a unique index on the active payment row for each order. If create-payment is called again, the existing PayPal order ID is returned instead of creating a new one.
3. **API to PayPal:** every create and capture call sends a `PayPal-Request-Id` header derived from our payment ID and the operation. PayPal treats a repeat with the same ID as the same request, so a network retry cannot capture twice.
4. **PayPal-side invoice check:** our order ID is sent as `invoice_id`. PayPal rejects a second payment for the same invoice ID (`DUPLICATE_INVOICE_ID`).
5. **Conditional state change:** marking the order paid is `UPDATE orders SET status='PAID' … WHERE id=$1 AND status='PENDING_PAYMENT'`. Only the first of the capture response or the webhook changes the row; the second finds nothing to update and does nothing.
6. **Webhook dedupe:** a `processed_webhook_events(event_id PRIMARY KEY)` row is inserted in the **same transaction** as the order update. A repeated event hits the constraint and is acknowledged without being processed again.

If PayPal answers a capture with `ORDER_ALREADY_CAPTURED` (for example, after a timeout and retry), the API reads the PayPal order and records the existing capture instead of failing.

### 5.3 Cache consistency
Cache-aside with TTLs (catalog 5 minutes, KPIs 60 seconds). The relevant keys are deleted after a write commits. Product pages **never cache stock counts** shown at checkout: availability is always read from Postgres there. Trade-off: a listing may show stock that is a few seconds old, but checkout is always correct.

---

## 6. Security requirements and how they map to the design

| Requirement | Implementation |
|---|---|
| Input validation | Zod schemas on body, query and params in middleware; unknown fields rejected; size limits (`express.json({ limit: '100kb' })`) |
| Password hashing | bcrypt cost 12; passwords never logged; the same response time whether or not the user exists |
| JWT security | **RS256**: the private key exists only in the Node API, and the Python chat service gets the public key. `exp`, `iss` and `aud` are checked and the algorithm is pinned on verify, in both services. Refresh tokens are rotated and stored hashed |
| SQL injection | Prisma query builder and tagged `$queryRaw` templates only; **`$queryRawUnsafe` is banned** (enforced with a lint rule) |
| RBAC | `authenticate` and `requireRole` middleware, plus ownership checks in services |
| Rate limiting | Global (for example, 300 requests per 15 minutes per IP); auth (5 logins per 15 minutes per IP+email); chatbot (§3 M8); checkout (10 per minute per user) |
| Transport and headers | `helmet`, strict CORS allow-list, HTTPS in production, `SameSite=Strict` + `Secure` + `HttpOnly` refresh cookie |
| Secrets | `.env` for local dev only and git-ignored; config validated with Zod at startup (the app refuses to boot with missing or weak secrets) |
| Payments | No card data touches our servers (PayPal buttons); PayPal credentials only in the Node API; webhooks verified through PayPal's verification API; captured amount checked against the order total |
| Guest orders | Order access secrets stored hashed; order lookup rate-limited and limited to status only |
| LLM safety | Tools are read-only, the user is fixed on the server, output is rendered as text (no raw HTML), conversation length is capped |

---

## 7. Out of scope for v1 (explicit)
Multi-vendor marketplace, multi-currency, real tax and shipping calculation, reviews and ratings, coupons and promotions, wishlists, file upload for images, i18n, a mobile app, analytics beyond the dashboard KPIs, partial refunds, and email verification and password reset.

**Email notifications** are still out of scope. With guest checkout they become much more useful (an order confirmation email is how a guest keeps the order number), so they are the **first recommended addition after v1**. Until then, the confirmation page tells the guest to save their order number.

---

## 8. Risks and open questions

Q1–Q5 are answered (see the revision note at the top).

| # | Risk | Mitigation |
|---|------|------------|
| R1 | The LLM API key and per-message cost need budget limits | Per-user and per-IP rate limit, maximum reply length, capped conversation history |
| R2 | PayPal webhooks need a public URL in local dev | A tunnel such as ngrok, or rely on the capture response plus the reconciliation job (PAY-8) |
| R3 | Guest checkout invites card-testing fraud | Rate limits on checkout and payment per IP, and PayPal's own risk checks. A CAPTCHA can be added later if needed |
| R4 | Two runtimes (Node + Python) | Shared JWT public key and a shared OpenAPI contract; both in Docker Compose and CI |

---

## 9. Delivery plan (module order)

The workflow lists authentication as Step 6. However, every other module depends on it (cart, orders and admin all need `req.user` and roles). I will therefore **build the auth backend first** and add the auth UI with the other frontend work. Each module is delivered complete (explanation, folders, code, API examples, error handling, tests) before the next one starts.

| Order | Module | Depends on |
|---|---|---|
| 0 | Foundation: monorepo, config, logger, error middleware, Prisma, Redis, rate limiter, Docker Compose | — |
| 1 | Auth and users (RBAC) | 0 |
| 2 | Catalog (products, categories, cache) | 1 |
| 3 | Inventory | 2 |
| 4 | Cart | 2, 3 |
| 5 | Orders (checkout, state machine, expiry job) | 3, 4 |
| 6 | Payments (PayPal, webhooks, reconciliation, idempotency) | 5 |
| 7 | Admin dashboard (API + UI) | 2–6 |
| 8 | Storefront UI (catalog, variants, cart, guest checkout) | 1–6 |
| 9 | AI chat service (Python/FastAPI) + chat widget | 1, 2, 5 |
| 10 | Security and performance review, load and concurrency tests | all |

Next: **Step 2 — System architecture** (component diagram, layering such as routes → controllers → services → repositories, request flows for checkout and payment, and the caching and rate-limit topology).
