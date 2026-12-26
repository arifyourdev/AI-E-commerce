# Step 2 — System Architecture

Status: Draft for review · Date: 2026-12-18 · Builds on [01-requirements-analysis.md](01-requirements-analysis.md) (revision 2)

---

## 1. Architecture style and why

**A modular monolith (Node API), plus one separate service (Python chat).**

| Option | Verdict | Reason |
|---|---|---|
| Microservices (one service per module) | ❌ | Checkout must reserve stock, create the order and record the payment **in one database transaction**. Split across services, that needs sagas and distributed failure handling, which is a big cost for one team at this scale |
| **Modular monolith** | ✅ **Chosen for the core** | One deployable unit and one transaction for checkout. Modules have strict boundaries (§4), so one can be split out later if it ever needs to be |
| Separate chat service | ✅ **Chosen for AI** | Your requirement (Python). It is a good fit anyway: it scales, fails and is deployed separately from checkout, and it never touches the database |

A **worker** process runs from the same Node codebase with a different entry point (`worker.ts`) and handles background jobs. It scales and restarts separately from the API.

---

## 2. Container view

```mermaid
flowchart LR
  B[Browser] -->|HTTPS| NX[nginx reverse proxy<br/>TLS, gzip, edge rate limit]
  NX -->|/| WEB[Next.js web<br/>SSR + client]
  NX -->|/api/v1/chat| CHAT[Chat service<br/>Python FastAPI]
  NX -->|/api/v1/*| API[Node API<br/>Express modular monolith]
  WEB -->|server-side fetch<br/>public catalog| API
  CHAT -->|tool calls<br/>with the user's JWT| API
  CHAT -->|Chat Completions| CL[(OpenAI API)]
  API --> PG[(PostgreSQL 16)]
  API --> RD[(Redis 7)]
  CHAT --> RD
  WK[Node worker<br/>scheduled jobs] --> PG
  WK --> RD
  API -->|Orders v2, refunds,<br/>webhook verification| PP[(PayPal)]
  WK -->|reconciliation| PP
  PP -->|webhooks| NX
```

| Container | Tech | Responsibility | Scales by |
|---|---|---|---|
| nginx | nginx | TLS, routing by path, request size limits, a coarse per-IP limit, buffering turned off for the chat SSE stream | 1–2 instances |
| web | Next.js (App Router), React, TS | Storefront pages (server-rendered for SEO), cart and checkout UI, chat widget | Stateless; N replicas |
| admin | React SPA (Vite), TS | Admin dashboard and management screens; static files served by nginx at `/admin/` on the same origin (`infra/nginx/shop.conf`). No SEO needs, so no server rendering (decided in Module 8; see [12-module-7b-admin-ui.md](12-module-7b-admin-ui.md)) | Static files |
| api | Node 24, Express 5, TS 6, Prisma 7 | All business rules, authentication and authorization, the source of truth for every write | Stateless; N replicas |
| worker | Same codebase as api | Expire reservations, reconcile PayPal, clean up old carts and idempotency keys | 1+ (jobs are safe to run concurrently, §8) |
| chat | Python 3.12, FastAPI, `openai` SDK (changed from `anthropic` in Module 9, see [13-module-9-chat.md](13-module-9-chat.md)), `httpx` | The chatbot conversation loop and its tools; streams replies over SSE | Stateless; N replicas |
| postgres | PostgreSQL 16 | Source of truth | Vertically, then read replicas for reports |
| redis | Redis 7 | Cache, rate-limit counters, chat conversation history (24-hour expiry) | Single instance, then managed or replicated |

### Why one origin behind nginx
The browser sees a single origin (`https://shop.example.com`), and nginx routes by path. This has three benefits:
- **No CORS** for the app's own requests.
- Cookies can be `SameSite=Strict` (refresh token) and `SameSite=Lax` (guest cart, guest order access).
- The chat service and the API share the same login without cross-site token passing.

Trade-off: nginx must be configured carefully for SSE (`proxy_buffering off` on the chat route). Next.js could act as the proxy instead, but that ties API availability to the web tier.

---

## 3. Monorepo layout

```
ai-eccomerce/
├─ apps/
│  ├─ api/                    # Node API + worker (one codebase, two entry points)
│  │  ├─ prisma/              # schema.prisma, migrations/, seed.ts
│  │  ├─ src/
│  │  │  ├─ server.ts         # HTTP entry point
│  │  │  ├─ worker.ts         # background jobs entry point
│  │  │  ├─ app.ts            # builds the Express app (no listen, so tests can use it)
│  │  │  ├─ container.ts      # composition root: wires repositories → services → controllers
│  │  │  ├─ config/           # env schema (Zod), loaded and validated at startup
│  │  │  ├─ common/           # errors/, middleware/, http/, db/, cache/, logger, ids
│  │  │  ├─ modules/
│  │  │  │  ├─ auth/  users/  catalog/  inventory/
│  │  │  │  ├─ cart/  orders/  payments/  admin/
│  │  │  └─ jobs/             # job definitions run by worker.ts
│  │  └─ test/                # integration, concurrency and e2e-api tests
│  ├─ web/                    # Next.js app
│  │  └─ src/app/ (routes), components/, features/<module>/, lib/api-client.ts
│  └─ chat/                   # Python FastAPI chat service
│     ├─ app/ main.py, config.py, auth.py, ratelimit.py, conversation.py,
│     │       llm.py, tools/ (registry + one file per tool), api_client.py
│     └─ tests/
├─ packages/
│  └─ shared/                 # Zod schemas, DTO types, error codes, money helpers (TS)
├─ infra/
│  ├─ postgres/init/          # creates the test database (compose.yaml is at the repo root)
│  └─ nginx/nginx.conf
└─ docs/
```

### The same folders in every API module
```
modules/orders/
├─ orders.routes.ts       # paths → middleware chain → controller method
├─ orders.controller.ts   # HTTP only: parse the request, call the service, shape the response
├─ orders.service.ts      # business rules and transactions; no Express types
├─ orders.repository.ts   # database access only (Prisma); returns domain objects
├─ orders.schemas.ts      # Zod schemas for request bodies, queries and params
├─ orders.state.ts        # order state machine (allowed transitions)
├─ orders.errors.ts       # module-specific AppError subclasses
├─ orders.types.ts
└─ index.ts               # public interface of the module: what other modules may import
```

---

## 4. Layers and module boundaries

```mermaid
flowchart TB
  R[routes] --> C[controller] --> S[service] --> RP[repository] --> DB[(Prisma / Postgres)]
  S --> P[ports: other modules' service interfaces,<br/>CachePort, PaymentProvider, Clock]
```

**Rules (checked in code review and by an ESLint import rule):**
1. A layer may only call the layer below it. Controllers never touch Prisma; services never touch `req` or `res`.
2. A module may import **only another module's `index.ts`**, never its internal files.
3. Only repositories import Prisma. The one exception is the shared `db.transaction()` helper, which hands a transaction client to services (a "unit of work").
4. Dependencies are passed in through constructors and wired in `container.ts`. No DI framework: explicit wiring is easier to read and to test.

### Module dependency graph (no cycles)
```mermaid
flowchart LR
  auth --> users
  catalog --> inventory
  cart --> catalog
  cart --> inventory
  orders --> cart
  orders --> inventory
  payments --> orders
  admin --> catalog & inventory & orders & payments & users
```
- `payments` depends on `orders` through a narrow interface (`OrderPaymentPort`: `markPaid`, `markPaymentFailed`, `getPayableOrder`). `orders` never imports `payments`, which keeps the payment provider swappable.
- `inventory` exposes `reserve(lines, tx)`, `release(lines, tx)`, `commitSale(lines, orderId, tx)`, `restock(lines, orderId, actor, tx)` and `getAvailable(ids)`. Each write takes the caller's transaction, so checkout stays atomic ([07-module-3-inventory.md](07-module-3-inventory.md)).

### How the design follows SOLID
| Principle | Where it shows up |
|---|---|
| **S**ingle responsibility | Route, controller, service and repository each have one job. The state machine is its own file |
| **O**pen/closed | `PaymentProvider` interface: adding another gateway means a new class, not changes to orders. The error middleware maps any `AppError` subclass without changes |
| **L**iskov substitution | `PayPalProvider` and the fake `TestPaymentProvider` (used in tests) honour the same contract, including the idempotency behaviour |
| **I**nterface segregation | Payments sees only `OrderPaymentPort`, not the whole orders service. Services take a small `CachePort` (`get`, `set`, `del`), not the whole Redis client |
| **D**ependency inversion | Services depend on interfaces (`ProductRepository`, `PaymentProvider`, `Clock`). Concrete classes are chosen in `container.ts`; tests pass fakes |

---

## 5. API conventions

| Topic | Convention |
|---|---|
| Base path | `/api/v1/...`; breaking changes go to `/api/v2` |
| Format | JSON; field names in camelCase; money as **integer cents** plus `currency: "USD"` |
| Auth | `Authorization: Bearer <access JWT>`. The refresh token lives in an httpOnly cookie, sent only to `/api/v1/auth/refresh` and `/api/v1/auth/logout` |
| Guest identity | `cart_token` cookie (httpOnly, `SameSite=Lax`, 30 days); `order_access` cookie per guest order (httpOnly, path `/api/v1/orders`) |
| Pagination | `?limit=20&cursor=<opaque>` → `{ "data": [...], "nextCursor": "…" \| null }` |
| Idempotency | `Idempotency-Key: <UUID>` header, **required** on checkout, create-payment and capture (§7) |
| Errors | One format: `{ "error": { code, message, details?, requestId } }` (§9) |
| Request ID | `X-Request-Id`, taken from nginx or generated, returned on every response and passed on to every downstream call |
| Contract | OpenAPI 3.1 generated from the shared Zod schemas (`@asteasolutions/zod-to-openapi`). The chat service's API client is written against it |

---

## 6. Main request flows

### 6.1 Login and token refresh
```mermaid
sequenceDiagram
  participant B as Browser
  participant A as API
  participant DB as Postgres
  B->>A: POST /auth/login {email, password}
  A->>A: rate-limit check (IP + email)
  A->>DB: find user, bcrypt.compare
  A->>DB: insert refresh_token (hash, family id, expiry)
  A-->>B: 200 {accessToken} + Set-Cookie refresh (HttpOnly, Secure, SameSite=Strict, Path=/api/v1/auth)
  Note over B: access token kept in memory only (never localStorage)
  B->>A: POST /auth/refresh (cookie + X-Requested-With header)
  A->>DB: find token by hash: valid? → revoke it, insert a new one (same family)
  alt the token was already used
    A->>DB: revoke the whole family (likely theft)
    A-->>B: 401
  end
  A-->>B: 200 {accessToken} + new cookie
```

### 6.2 Checkout, stock reservation and PayPal payment
This is the most important flow. It adds one state to the order state machine: **`CAPTURING`**.

```mermaid
stateDiagram-v2
  [*] --> PENDING_PAYMENT: checkout (stock reserved)
  PENDING_PAYMENT --> CAPTURING: capture started
  CAPTURING --> PAID: capture COMPLETED
  CAPTURING --> PENDING_PAYMENT: capture declined (buyer may retry)
  PENDING_PAYMENT --> EXPIRED: 15 min passed (stock released)
  PENDING_PAYMENT --> CANCELLED: buyer cancels (stock released)
  PAID --> FULFILLED: admin ships
  FULFILLED --> DELIVERED
  PAID --> REFUNDED
  FULFILLED --> REFUNDED
```

**Why `CAPTURING` exists:** the expiry job and a capture could otherwise race. The job might release the stock while PayPal is taking the money. The capture first changes the order **`PENDING_PAYMENT → CAPTURING` with a conditional UPDATE** (only if the reservation has not expired). The expiry job only touches `PENDING_PAYMENT` orders, so it can never expire an order that is being captured. This also avoids holding a database lock during the slow PayPal HTTP call.

```mermaid
sequenceDiagram
  participant B as Browser (PayPal buttons)
  participant A as Node API
  participant DB as Postgres
  participant PP as PayPal
  B->>A: POST /checkout (Idempotency-Key, address, email)
  A->>DB: BEGIN
  A->>DB: read cart lines, current prices
  A->>DB: for each variant (in ID order): UPDATE … SET stock_reserved += qty WHERE available >= qty
  A->>DB: INSERT order (PENDING_PAYMENT, expires_at = now()+15m) + order lines (snapshot)
  A->>DB: clear cart, save idempotency result
  A->>DB: COMMIT
  A-->>B: 201 {orderNumber, total}
  B->>A: POST /orders/:orderNumber/payments/paypal (Idempotency-Key)
  A->>PP: POST /v2/checkout/orders (PayPal-Request-Id, invoice_id = order id, amount from server)
  PP-->>A: {id: PAYPAL_ORDER_ID, status: CREATED}
  A->>DB: INSERT payment (order_id unique while active)
  A-->>B: {paypalOrderId}
  B->>PP: buyer approves in the PayPal popup
  B->>A: POST /orders/:orderNumber/payments/paypal/capture (Idempotency-Key)
  A->>DB: UPDATE orders SET status=CAPTURING WHERE status=PENDING_PAYMENT AND expires_at > now()
  alt 0 rows (expired or cancelled)
    A-->>B: 409 ORDER_NOT_PAYABLE (no money moved)
  end
  A->>PP: POST /v2/checkout/orders/{id}/capture (PayPal-Request-Id)
  alt COMPLETED and amount matches
    A->>DB: BEGIN; status=PAID; inventory.commit (on_hand -= qty, reserved -= qty); store capture id; COMMIT
    A-->>B: 200 PAID
  else declined (e.g. INSTRUMENT_DECLINED)
    A->>DB: status back to PENDING_PAYMENT
    A-->>B: 402 PAYMENT_DECLINED (buyer may choose another funding source)
  else timeout or unknown
    Note over A,DB: order stays CAPTURING; the reconciliation job resolves it with GET /v2/checkout/orders/{id}
    A-->>B: 202 PAYMENT_PROCESSING
  end
  PP-)A: webhook PAYMENT.CAPTURE.COMPLETED
  A->>PP: POST /v1/notifications/verify-webhook-signature
  A->>DB: BEGIN; INSERT processed_webhook_events(event_id); conditional move to PAID (no-op if already PAID); COMMIT
```

### 6.3 Chat request
```mermaid
sequenceDiagram
  participant B as Browser (chat widget)
  participant C as Chat service (FastAPI)
  participant R as Redis
  participant L as Claude API
  participant A as Node API
  B->>C: POST /api/v1/chat {conversationId?, message} (+ Bearer JWT if logged in)
  C->>C: verify JWT with the RS256 public key (optional, guests allowed)
  C->>R: rate-limit counter (per user, or per IP for guests)
  C->>R: load history for (conversationId, owner)
  loop at most 5 tool rounds
    C->>L: messages.stream(system, tools, history)
    L-->>C: streamed text and/or tool_use
    C-->>B: SSE text deltas
    C->>A: tool call, e.g. GET /api/v1/products?q=…, or GET /api/v1/me/orders (passes on the user's JWT)
    A-->>C: JSON (already authorized and filtered by the API)
  end
  C->>R: save history (24-hour expiry)
  C-->>B: SSE done
```

**Chat design decisions:**
| Decision | Why | Trade-off |
|---|---|---|
| History is stored **on the server** (Redis), tied to the owner (user ID or anonymous session) | The client cannot forge earlier assistant messages or tool results to change the bot's behaviour | Redis memory use; history is lost after 24 hours (acceptable) |
| Tools are **read-only HTTP calls to the Node API**, passing on the user's JWT | One place enforces authorization; the chat service has no database access | One extra network hop per tool call |
| The tool list depends on who is asking: guests do not get `get_my_orders` | The model cannot call a tool it was never given | — |
| Tool results sent to the LLM are trimmed: order number, status, items and totals, but **no address, email or payment data** | Less personal data sent to a third party | The bot cannot answer "what address did I use?" (by design) |
| Messages API with a hand-written tool loop (Python SDK `client.messages.stream(...)`), model **`claude-opus-5-5`** with effort set explicitly to `low` for chat, and server-side **refusal fallback** turned on | Low latency, full control of authorization per request, and the stable system prompt and tool list are **cached** (prompt caching) | Anthropic's **Managed Agents** (a hosted agent loop with a sandbox) is the alternative. It is not needed here because the tools are plain internal HTTP calls and no sandbox is required. Managed Agents is in beta, bills session runtime on top of tokens and keeps session history until deleted |

The exact SDK calls will be taken from the official SDK documentation when the chat module is built (module 9). The model and effort level will be environment settings.

---

## 7. Idempotency design (Postgres-backed)

The `idempotency_keys` table has these columns: `key`, `scope` (user ID or guest cart token), `route`, `request_hash`, `status` (`IN_PROGRESS` / `COMPLETED`), `response_status`, `response_body`, `created_at`. The primary key is `(scope, route, key)`.

```
1. INSERT … status=IN_PROGRESS            -- succeeds → run the handler
2. On unique conflict, read the row:
     different request_hash  → 422 IDEMPOTENCY_KEY_REUSED
     IN_PROGRESS             → 409 REQUEST_IN_PROGRESS (client retries later)
     COMPLETED               → replay the stored status and body
3. The handler finishes → UPDATE … COMPLETED with the response
   (in the SAME transaction as the business write, where there is one)
4. The handler fails (any error) → delete the IN_PROGRESS row. Nothing was
   written, so the client may retry with the same key, e.g. after fixing its
   cart (changed in Module 5: replaying a stored 409 INSUFFICIENT_STOCK would
   block a legitimate retry). An IN_PROGRESS row older than 60 s (crashed
   process) is taken over by the next request.
```
**Why Postgres and not Redis:** the key must be committed **together** with the order it protects. A Redis key could survive while the order transaction rolls back, or the other way round. Keys are deleted after 24 hours by a worker job.

---

## 8. Background jobs (worker)

| Job | Every | What it does |
|---|---|---|
| `expire-reservations` | 1 min | Finds `PENDING_PAYMENT` orders with `expires_at < now()` → `EXPIRED`, releases reserved stock |
| `reconcile-paypal` | 5 min | Finds orders that are `CAPTURING`, or `PENDING_PAYMENT` with a PayPal order older than 10 minutes. Asks PayPal for the real state and finishes the order (PAID / back to PENDING / leave it) |
| `cleanup-guest-carts` | daily | Deletes guest carts untouched for 30 days |
| `cleanup-idempotency-keys` | hourly | Deletes keys older than 24 hours |

**Running several workers safely:** each job selects its batch with `SELECT … FOR UPDATE SKIP LOCKED LIMIT 100` inside a transaction, so two workers never process the same row. Schedules are simple `setInterval` loops with a small random delay added.
*Trade-off:* this needs no extra library and no extra infrastructure, but there is no job dashboard and no retry queue. If jobs grow, **BullMQ** (Redis-backed) is the natural next step.

---

## 9. Error-handling architecture

```
AppError (code, httpStatus, message, details?, isOperational=true)
├─ ValidationError           400  VALIDATION_FAILED     (from Zod; details = field issues)
├─ UnauthorizedError         401  UNAUTHORIZED / TOKEN_EXPIRED
├─ ForbiddenError            403  FORBIDDEN
├─ NotFoundError             404  <ENTITY>_NOT_FOUND
├─ ConflictError             409  e.g. EMAIL_TAKEN, INVALID_STATE_TRANSITION, REQUEST_IN_PROGRESS
│  └─ InsufficientStockError 409  INSUFFICIENT_STOCK (details per variant)
├─ PaymentDeclinedError      402  PAYMENT_DECLINED
├─ UnprocessableError        422  IDEMPOTENCY_KEY_REUSED, AMOUNT_MISMATCH
├─ RateLimitedError          429  RATE_LIMITED (+ Retry-After header)
├─ UpstreamError             502  PAYMENT_PROVIDER_ERROR
└─ ServiceUnavailableError   503  DEPENDENCY_UNAVAILABLE
```

- **One error middleware** at the end of the Express chain. Express 5 passes rejected promises from async handlers to it automatically, so there are no `try/catch` wrappers in controllers.
- Mapping: `AppError` → its own status. `ZodError` → 400. Prisma `P2002` (unique violation) → 409, and `P2025` (record not found) → 404. Anything else → **500 `INTERNAL_ERROR`**, with the full error logged and only `requestId` returned.
- Errors are logged at `warn` for 4xx and `error` for 5xx, with the request ID, user ID and route. Passwords, tokens, cookies and `Authorization` headers are always removed from logs (pino `redact`).
- `process.on('unhandledRejection' | 'uncaughtException')` → log, stop accepting requests, exit. The orchestrator restarts the process, because state may be corrupt.
- **Python chat:** FastAPI exception handlers return the **same error format**. A failure of the Claude API or a tool becomes an SSE `error` event with a friendly message; the stream never just stops.

---

## 10. Caching topology (Redis, cache-aside)

| Key pattern | Holds | Expires | Invalidated when |
|---|---|---|---|
| `catalog:g{gen}:product:{slug}` | Product detail plus variants (**without stock**; stock is read live per request) | 5 min | Any catalog write increments `catalog:gen` |
| `catalog:g{gen}:list:{hash(query)}` | A page of listing results (with an in-stock flag) | 1 min | Same |
| `catalog:g{gen}:categories` | Category tree | 1 h | Same |
| `adm:kpi:{range}` | Dashboard KPIs | 60 s | Expiry only |
| `rl:*` | Rate-limit counters | window | — |
| `chat:conv:{id}` | Chat history + owner | 24 h | — |

- **One generation counter for the whole catalog** (refined in Module 2, see [06-module-2-catalog.md](06-module-2-catalog.md)): we cannot know which cached list pages contain a product, so a write increments `catalog:gen`, and every catalog key includes the generation. This also closes the cache-aside race where a reader stores data it loaded just before a write. Old entries are never read again and expire on their own. *Trade-off:* the whole listing cache is cleared on any product change. That is fine for a catalog that changes rarely compared with how often it is read.
- **Stock is never cached for decisions.** Product detail reads stock live on every request; listing pages carry an in-stock flag that may be up to a minute old. Cart and checkout always read Postgres.
- **If Redis is down,** reads fall back to Postgres (with a short timeout on the Redis call) and the readiness check reports "degraded", not "down".

---

## 11. Rate-limiting topology

| Layer | Limit | Store | If Redis is down |
|---|---|---|---|
| nginx | ~20 requests/s per IP, short bursts allowed (`limit_req`) | nginx memory | n/a |
| API global | 300 / 15 min per IP | Redis (`rate-limit-redis`) | Allow (fail open) |
| `POST /auth/login`, `/auth/register` | 5 / 15 min per IP+email; 20 / 15 min per IP | Redis | **Block (fail closed)** |
| Cart writes (`POST/PATCH/DELETE /cart…`) | 120 / min per IP | Redis | Allow (fail open: shopping continues; checkout is protected separately) |
| `POST /checkout`, payment endpoints | 10 / min per user or cart token; 30 / min per IP | Redis | Block (fail closed) |
| `POST /orders/lookup` (guest; POST keeps the email out of URLs and logs) | 5 / 15 min per IP | Redis | Block (fail closed) |
| Chat | 20 messages / 10 min per user or IP; at most 2,000 characters per message | Redis (`INCR` + `EXPIRE`) | Block (fail closed: protects the LLM budget) |

nginx sets `X-Forwarded-For` and Express is configured with `app.set('trust proxy', 1)`, so the real client IP is used, not the proxy's.

---

## 12. Security architecture

**Where trust begins and ends:**
1. Browser → nginx: untrusted. Everything is validated.
2. nginx → services: private network. Services are not exposed publicly.
3. Chat → API: the chat service is **not** trusted more than a browser. It passes on the user's token and has no special API key that grants extra rights.
4. API → PayPal: outgoing HTTPS. Credentials are only in the API and worker environment.
5. PayPal → API (webhooks): untrusted until verified through PayPal's verification API.

| Concern | Control |
|---|---|
| CSRF | The access token is sent in a header, so ordinary requests are not exposed. For routes that use cookies (refresh, cart, guest order), the `SameSite` cookie setting **plus** an `Origin` check middleware on every state-changing request |
| XSS | React escapes output by default; a strict Content Security Policy that allows only the PayPal SDK domains; chat output shown as plain text or sanitised Markdown; access token kept in memory only |
| Secrets | Env variables validated at startup (Zod in Node, `pydantic-settings` in Python). RS256 private key only in the API. Nothing secret is sent to the browser (only `NEXT_PUBLIC_PAYPAL_CLIENT_ID`) |
| Headers | `helmet` on the API; security headers set in nginx |
| Dependencies | `npm audit` / `pip-audit` in CI; lockfiles committed |
| Admin | Server-side `requireRole('ADMIN')` on every `/api/v1/admin/*` route; admin actions written to an audit log |

---

## 13. Observability

- **Logs:** JSON to stdout. Node uses `pino` (plus `pino-http`); Python uses the standard `logging` module with a JSON formatter. Every line carries `requestId`, and the ID is passed nginx → api / chat → api.
- **Health checks:** `GET /health` (the process is alive) and `GET /ready` (Postgres and Redis respond) on api and chat.
- **Metrics (planned for module 10):** request rate, error rate and latency per route; checkout success rate; capture outcomes; chat tokens used. Exposed in Prometheus format.

---

## 14. Deployment

| Environment | Setup |
|---|---|
| Local | `docker compose up`: nginx, web, api, worker, chat, postgres, redis. PayPal **sandbox**; webhooks through a tunnel, or rely on the reconciliation job |
| Production (reference) | The same images on any container platform. Managed Postgres (with backups and point-in-time recovery) and managed Redis. 2+ replicas of api, web and chat; 1–2 workers. Migrations run as a separate one-off step before a deploy (`prisma migrate deploy`), never when the app starts |

Rolling deploys work because every service is stateless and database changes are made backward-compatible: add the new column first, release the code, then remove the old column in a later release.

---

## 15. Decisions made in this step

| # | Decision | Main alternative rejected |
|---|---|---|
| D1 | Modular monolith + separate Python chat service | Microservices |
| D2 | One origin via nginx path routing | CORS across subdomains |
| D3 | Manual dependency injection in `container.ts` | DI framework (inversify / tsyringe) |
| D4 | `CAPTURING` state to separate capture from expiry | Database lock held during the PayPal call |
| D5 | Idempotency keys in Postgres, in the same transaction as the write | Redis keys |
| D6 | Worker jobs with `SKIP LOCKED` polling | BullMQ (kept for later) |
| D7 | Chat history on the server, tools through the API with the user's JWT | History sent by the client; chat reading the database directly |
| D8 | Listing cache cleared by a generation counter | Tracking which pages contain which product |
| D9 | PayPal over REST with `fetch` | PayPal Node SDK |

**Next: Step 3, the database schema.** Tables, constraints (including the stock `CHECK`s and the unique indexes that protect against duplicate payments), indexes, the Prisma schema, migrations and seed data.
