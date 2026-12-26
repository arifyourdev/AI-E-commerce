# Module 0 — Foundation

Status: Done · Date: 2026-12-18 · Builds on Steps 1–3

The base every feature module plugs into: workspace, Docker infrastructure, configuration, logging, error handling, validation, Redis cache, rate limiting, health checks, background jobs and graceful shutdown. It has no business features yet; module 1 (authentication) is the first to add routes.

---

## 1. Changes to earlier decisions

| Earlier | Now | Why |
|---|---|---|
| Node.js 22 LTS | **Node.js 24 LTS** | Node 24 is the active LTS line (Node 22 is in maintenance). Installed locally and used in the Docker image |
| TypeScript (latest) | **TypeScript 6.0.3** | TypeScript 7.1 is out, but typescript-eslint 8.76 supports only `<6.1` |
| `infra/docker-compose.yml` | **`compose.yaml` at the repository root** | Compose then reads the root `.env` without extra flags. `infra/` keeps the Postgres init script (and nginx later) |
| Postgres on host port 5432 | **Host port 5433** (configurable: `POSTGRES_HOST_PORT`) | A local PostgreSQL installation already uses 5432 on this machine. Inside Docker it is still 5432 |
| Jest or Vitest | **Vitest 5** | Native ESM and TypeScript, with no extra transform setup |
| — | npm `overrides`: `effect` 3.22.6 | Prisma 7.10.1's CLI pins `effect` 3.20.0, which has a high-severity ReDoS advisory. The override brings `npm audit` to **0 vulnerabilities**. Prisma CLI commands were re-tested with it |

---

## 2. Folder structure

```
ai-eccomerce/
├─ package.json            # npm workspaces, lint/typecheck/test scripts, overrides
├─ tsconfig.base.json      # strict, NodeNext ES modules
├─ eslint.config.js        # TS rules + architecture rules (§6)
├─ compose.yaml            # postgres 16, redis 7; profile "app": migrate, api, worker
├─ .env.example            # copy to .env (git-ignored)
├─ .gitignore  .gitattributes  .dockerignore  .nvmrc
├─ infra/postgres/init/01-create-test-database.sh   # creates <db>_test on first start
└─ apps/api/
   ├─ Dockerfile           # deps → build → runtime (non-root "node" user)
   ├─ package.json  tsconfig.json  tsconfig.build.json  vitest.config.ts  prisma.config.ts
   ├─ prisma/              # Step 3: schema, migrations, seed, SQL tests
   ├─ src/
   │  ├─ server.ts         # HTTP entry: env → container → connect → listen → shutdown hooks
   │  ├─ worker.ts         # jobs entry: env → container → connect → JobRunner
   │  ├─ app.ts            # createApp(deps): Express app, no listen (testable)
   │  ├─ container.ts      # composition root (manual dependency injection)
   │  ├─ config/env.ts     # Zod-validated environment
   │  ├─ common/
   │  │  ├─ logger.ts                  # pino with secret redaction
   │  │  ├─ errors/app-error.ts        # AppError hierarchy
   │  │  ├─ http/error-body.ts         # the one error response format
   │  │  ├─ middleware/                # request-logger, validate, rate-limit, error-handler
   │  │  ├─ db/prisma.ts               # Prisma 7 client (pg adapter), Db type, error helpers
   │  │  ├─ cache/redis.ts, cache.ts   # ioredis client, CachePort (fails open)
   │  │  ├─ health/health.routes.ts    # /health, /ready
   │  │  ├─ jobs/job-runner.ts         # interval scheduler for the worker
   │  │  └─ lifecycle/shutdown.ts      # SIGTERM/SIGINT/crash handling
   │  ├─ jobs/cleanup-idempotency-keys.job.ts
   │  └─ generated/prisma/            # Prisma client (git-ignored, built by `prisma generate`)
   └─ test/
      ├─ support/   # test-env (separate DB/Redis), global-setup (fresh schema), fakes
      ├─ unit/      # 6 files, 35 tests, no Docker needed
      └─ integration/ # 4 files, 12 tests, real Postgres 16 + Redis 7
```

---

## 3. How to run it

```bash
cp .env.example .env          # once
npm install                   # once
npm run infra:up              # postgres + redis in Docker, waits until healthy
cd apps/api
npm run db:deploy             # apply migrations
npm run db:seed               # sample data + admin (from SEED_ADMIN_* in .env)
npm run dev                   # API on http://localhost:4000 (auto-reload)
npm run dev:worker            # background jobs (separate terminal)

npm test                      # all tests (integration needs infra:up)
npm run test:unit             # unit tests only
npm run lint  (from root)     # ESLint, including architecture rules
```

Everything in containers (production-like): `docker compose --profile app up -d --build`. This runs migrations as a one-off job, then starts the API (port 4000) and the worker.

---

## 4. Request pipeline

```
request
 → helmet (security headers)
 → request logger (assigns X-Request-Id, req.log, one log line per request)
 → /health, /ready                      (no rate limit, no body parsing)
 → /api/v1 → global rate limiter (Redis, per IP, fails open)
           → express.json (100 kB limit)
           → module routers (from module 1 on): validate() → controller → service → repository
 → notFoundHandler (404 ROUTE_NOT_FOUND)
 → errorHandler (maps any error to the standard body; logs it)
```

---

## 5. API reference (this module)

### `GET /health`: liveness
```http
HTTP/1.1 200 OK
{"status":"ok"}
```
It doesn't check dependencies, so a database outage does not make the orchestrator restart every API instance.

### `GET /ready`: readiness
| Situation | Status | Body |
|---|---|---|
| All up | 200 | `{"status":"ready","checks":{"database":"up","redis":"up"}}` |
| Redis down | 200 | `{"status":"degraded","checks":{"database":"up","redis":"down"}}` |
| Database down or slower than 1 s | 503 | `{"status":"not_ready","checks":{"database":"down","redis":"up"}}` |

### Standard error response (every endpoint)
```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "The request is invalid.",
    "details": [{ "location": "body", "path": "qty", "message": "Too small: expected number to be >0" }],
    "requestId": "f006fded-36f4-440b-8b20-ce9ee29ee858"
  }
}
```

### Response headers
- `X-Request-Id` on every response. A safe incoming value (letters, digits, `._-`, max 64 characters) is reused; anything else is replaced with a UUID.
- `RateLimit` / `RateLimit-Policy` (IETF draft-8) on `/api` responses. `Retry-After` on 429.

---

## 6. Error handling

| Source | Status / code | Notes |
|---|---|---|
| `AppError` subclasses | its own status and code | `ValidationError` 400, `UnauthorizedError` 401, `ForbiddenError` 403, `NotFoundError` 404 (`<ENTITY>_NOT_FOUND`), `ConflictError` 409, `UnprocessableError` 422, `RateLimitedError` 429, `ServiceUnavailableError` 503 |
| `validate()` middleware | 400 `VALIDATION_FAILED` | Lists every problem with `location` (body, query, params) and `path`. `z.strictObject` rejects unknown fields (mass-assignment protection) |
| `ZodError` thrown in a service | 400 `VALIDATION_FAILED` | |
| Prisma `P2002` / `P2025` / `P2003` | 409 `ALREADY_EXISTS` / 404 `NOT_FOUND` / 409 `RELATED_RECORD_CONFLICT` | Column and constraint names are **not** exposed |
| Bad JSON / body over 100 kB / bad encoding | 400 `INVALID_JSON` / 413 `PAYLOAD_TOO_LARGE` / 415 | |
| Unknown route | 404 `ROUTE_NOT_FOUND` | |
| Rate limit hit | 429 `RATE_LIMITED` + `Retry-After` | |
| Redis down on a fail-closed limiter | 503 `RATE_LIMIT_UNAVAILABLE` | For login, checkout and chat (modules 1, 5, 9) |
| Anything else | 500 `INTERNAL_ERROR` | Generic message; full error logged with the request ID |

**Rejected promises:** Express 5 passes them from async handlers to the error middleware, so controllers need no `try/catch`.
**Crashes:** an unhandled rejection or uncaught exception logs `fatal`, shuts down gracefully, exits 1, and the orchestrator restarts the process.
**Logging:** 5xx responses are logged at `error`, 4xx at `warn`. Authorization headers, cookies, `Set-Cookie`, and any `password`, `token`, `accessToken` or `refreshToken` field are redacted.

### Redis behaviour (fail-open by design)
- Commands time out after 500 ms; the offline queue is disabled, so a Redis outage never hangs or piles up requests.
- At startup, the API and worker check the database (required) and wait up to 3 s for Redis (optional), then start.
- Cache: a failure behaves like a cache miss, so Postgres answers.
- Rate limits: each policy chooses `failClosed`. The global limit fails open.

### Architecture rules enforced by ESLint
| Rule | Enforcement |
|---|---|
| No `$queryRawUnsafe` / `$executeRawUnsafe` (SQL injection) | `no-restricted-properties` |
| A module imports another module only through its `index.ts` | `no-restricted-imports` in `src/modules/**` |
| Only `*.repository.ts` files import Prisma inside modules | `no-restricted-imports` |

All three were checked with deliberate violations (each was reported) and an allowed import (accepted). The temporary files were then deleted.

---

## 7. Test cases

**Unit (35 tests, no Docker):**
| File | Covers |
|---|---|
| `env.test.ts` | defaults and coercion; missing or invalid variables; every error reported at once |
| `error-handler.test.ts` | AppError passthrough; Prisma codes mapped without leaking columns; ZodError; unknown errors hidden; async handler errors caught; `Retry-After`; invalid JSON; 413; 404 route |
| `validate.test.ts` | parsed and coerced values; defaults; every issue with location and path; unknown fields rejected |
| `app.test.ts` | `/health`; `/ready` ready, degraded, not_ready and timeout; helmet headers; `x-powered-by` hidden; request ID reuse and replacement |
| `rate-limit.test.ts` | limit then 429 with `Retry-After` and policy header; `/health` never limited; custom key (per user) |
| `job-runner.test.ts` | repeats on interval; never overlaps itself; survives a failed run; `stop()` waits and signals abort |

**Integration (12 tests, real PostgreSQL 16.16 + Redis 7 in Docker):**
| File | Covers |
|---|---|
| `schema-constraints.test.ts` | Runs Step 3's SQL file on the migrated test database: **36/36** assertions |
| `reservation-race.test.ts` | **30 concurrent connections race for 5 units → exactly 5 succeed, reserved = 5.** This is the real-concurrency proof that PGlite could not give in Step 3 |
| `redis.test.ts` | cache `getOrSet`, TTL, `del`, `incr`; cache fails open and fast with Redis down; **one limit shared across two API instances**; fail-open lets traffic through; fail-closed returns 503 |
| `container.test.ts` | fully wired app: `/ready`, global rate-limit headers; degraded mode with Redis unreachable; idempotency-key cleanup deletes keys older than 24 h and keeps newer ones |

Integration tests use a separate `<db>_test` database (rebuilt from the real migrations before each run) and Redis database 15. They refuse to run against a database whose name does not end in `_test`.

---

## 8. Verification results

| Check | Result |
|---|---|
| `tsc` (strict) | ✅ 0 errors |
| `eslint .` | ✅ 0 problems |
| `npm audit` | ✅ 0 vulnerabilities |
| Unit + integration tests | ✅ **47/47** |
| Step 3 on real PostgreSQL 16.16 | ✅ migration applied; 36/36 constraint tests; seed run twice; Prisma drift check: "This is an empty migration" |
| Dev server smoke test | ✅ `/health`, `/ready`, 404 format, `INVALID_JSON`, request-ID handling, rate-limit headers |
| Docker images (`migrate`, `api`, `worker`) | ✅ built; the migrate job exits 0; the API is healthy and logs JSON; the API runs as user `node`; the worker starts with no errors |

**Bugs found by the tests and fixed:**
1. **Redis commands failed right after startup.** With the offline queue disabled, commands sent before the connection was ready failed, so the first requests after a deploy saw Redis as "down". Fixed with `container.connect()`, which waits for Redis (up to 3 s) before serving.
2. **A fail-closed rate limit returned 500 instead of 503.** express-rate-limit passes store errors to `next(err)` rather than throwing them, so my `try/catch` never ran. Fixed by wrapping `next`: our own 429 passes through, and store failures become 503 `RATE_LIMIT_UNAVAILABLE`.
3. **The worker logged a misleading error on every start.** It built an HTTP app (and rate limiter) it never used, and the rate limiter tried to load its Redis script too early. The HTTP app is now built only by the API process, after `connect()`.

---

## 9. Trade-offs in this module
- **Manual dependency injection** (`container.ts`) instead of a DI framework: explicit and easy to follow, but every new service needs one line of wiring.
- **The rate limiter wraps the library's `next`** to tell store failures apart from our own 429. This depends on express-rate-limit calling `next(err)` for store errors (true in 8.7.6, covered by an integration test, so an upgrade that changes it will fail the test).
- **pino-pretty in development only.** Logs are JSON everywhere else, for log tools.
- **Health probes are not under `/api` and not rate limited.** They must not be exposed through nginx publicly (module 8 will route only `/api` and `/`).

**Next: Module 1, authentication and users.** It covers registration, login, refresh-token rotation with theft detection, logout, `GET /me`, RS256 JWTs, `requireRole`, login rate limits (fail-closed) and account lockout.
