# Module 1 — Authentication & Users

Status: **complete**. 100 unit tests and 39 integration tests pass. `tsc` and `eslint` report no errors. A smoke test against the dev server passed.

This module covers requirements AUTH-1..AUTH-8 from [01-requirements-analysis.md](01-requirements-analysis.md) and the security design in [02-system-architecture.md §12](02-system-architecture.md).

## 1. What it does

| Capability | How |
|---|---|
| Registration | Email (trimmed, lower-cased), password, name. Signs the new user in straight away. The role is always `CUSTOMER`; admins are created by the seed script only. |
| Login | bcrypt check (cost 12; tests use 10). Returns a short-lived **access token** (JWT RS256, 15 min) in the body and a long-lived **refresh token** (opaque, 7 days) in an httpOnly cookie. |
| Session renewal | `POST /auth/refresh` **rotates** the refresh token on every use. If an old token is reused after a 10 s grace window, every token from that login (the *family*) is revoked, because reuse means theft. |
| Logout | This session (`/auth/logout`), or every session of the user (`/auth/logout-all`). |
| Authorization | `authenticate`, `optionalAuthenticate` (guests and customers) and `requireRole("ADMIN")` middleware, for later modules. |
| Brute-force defence | Login rate limit per IP (20/15 min, all attempts) and per email (5 failures/15 min). Registration limit per IP (10/h). Account lockout after 10 failures in a row from any IP (15 min). All of these **fail closed** when Redis is down. |

### Assumptions (new in this module)

- **A-M1-1** Clients are browsers on the shop's own origin (Next.js, behind the same nginx). A native mobile client would need the refresh token in the body instead; that needs a separate endpoint and is not built.
- **A-M1-2** There is no email verification or password reset yet. Both need an email provider, which the brief does not name. Password reset will reuse `logoutAll` (all sessions end on reset).
- **A-M1-3** One signing key at a time. Every token carries a `kid` (public-key fingerprint), so key rotation can be added later without breaking tokens already issued.

## 2. Folder structure (new and changed)

```
apps/api/
├── scripts/generate-jwt-keys.ts          npm run keys:generate → RSA-3072 key pair as base64 env lines
├── src/
│   ├── common/
│   │   ├── db/prisma.ts                  + TransactionRunner / createTransactionRunner
│   │   ├── middleware/csrf.ts            requireSameOrigin (X-Requested-With + Origin check)
│   │   ├── security/tokens.ts            generateOpaqueToken (32 random bytes), sha256Hex
│   │   └── time/clock.ts                 Clock, systemClock, FakeClock (tests)
│   ├── config/env.ts                     + APP_ORIGIN, JWT_*, cookie, bcrypt, login-limit vars
│   ├── container.ts                      wires users + auth; optional clock override
│   ├── jobs/cleanup-refresh-tokens.job.ts  every 6 h, deletes tokens expired more than 1 day ago
│   └── modules/
│       ├── users/
│       │   ├── users.types.ts            UserRecord, PublicUser, toPublicUser, normalizeEmail
│       │   ├── users.repository.ts       PrismaUserRepository (atomic failed-login counter)
│       │   └── index.ts                  public interface of the module
│       └── auth/
│           ├── auth.schemas.ts           Zod request schemas (strict objects)
│           ├── auth.errors.ts            INVALID_CREDENTIALS, TOKEN_EXPIRED, INVALID_TOKEN, REFRESH_TOKEN_*
│           ├── password-hasher.ts        bcrypt + dummy check for timing + rehash detection
│           ├── access-token.ts           key loading/validation, sign/verify (jose)
│           ├── refresh-token.repository.ts
│           ├── auth.service.ts           register / login / refresh / logout / logoutAll / getProfile
│           ├── auth.controller.ts        HTTP shaping + cookie handling
│           ├── auth.middleware.ts        authenticate, optionalAuthenticate, requireRole, currentUser
│           ├── auth.routes.ts            routes + rate limiters
│           └── index.ts
└── test/
    ├── support/test-keys.ts              key pair generated per run + baseTestEnv
    ├── unit/   access-token, auth-schemas, password-hasher, auth-middleware, auth-service, env
    └── integration/auth.test.ts          full HTTP flows against Postgres + Redis
```

Module boundary: `auth` imports `users` only through `users/index.js`. The ESLint rule from Module 0 enforces this.

## 3. Setup

```bash
cd apps/api
npm run keys:generate          # prints JWT_PRIVATE_KEY_BASE64=... and JWT_PUBLIC_KEY_BASE64=...
# paste both lines into the root .env (git-ignored), and set APP_ORIGIN
```

| Variable | Default | Notes |
|---|---|---|
| `APP_ORIGIN` | — (required) | e.g. `http://localhost:3000`; used by the CSRF Origin check |
| `JWT_PRIVATE_KEY_BASE64` / `JWT_PUBLIC_KEY_BASE64` | — (required) | RSA ≥ 2048 bits; checked at startup to be a matching pair |
| `JWT_ISSUER` / `JWT_AUDIENCE` | `shop-api` / `shop` | The Python chat service checks the same values |
| `ACCESS_TOKEN_TTL_SECONDS` | 900 | 60–3600 |
| `REFRESH_TOKEN_TTL_DAYS` | 7 | 1–90 |
| `COOKIE_SECURE` | `true` | Browsers accept Secure cookies on `http://localhost` |
| `BCRYPT_COST` | 12 | 10–15 |
| `RATE_LIMIT_LOGIN_IP_MAX` / `_EMAIL_MAX` / `_WINDOW_MS` | 20 / 5 / 15 min | |
| `RATE_LIMIT_REGISTER_MAX` / `_WINDOW_MS` | 10 / 1 h | |
| `LOGIN_LOCKOUT_THRESHOLD` / `LOGIN_LOCKOUT_MINUTES` | 10 / 15 | |

In production the private key goes in the secret store. Only the **public** key is given to the chat service.

## 4. Flows

### Login

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as API
  participant R as Redis
  participant D as Postgres
  B->>A: POST /auth/login {email, password}
  A->>R: login-ip and login-email counters (fail closed)
  A->>D: find user by email
  alt unknown email
    A->>A: bcrypt check against a dummy hash (same timing)
    A-->>B: 401 INVALID_CREDENTIALS
  else locked
    A-->>B: 429 RATE_LIMITED (same as the rate limit)
  else wrong password
    A->>D: failed_login_count + 1, lock at threshold (one UPDATE)
    A-->>B: 401 INVALID_CREDENTIALS
  else ok
    A->>D: reset counter, store SHA-256(refresh token)
    A-->>B: 200 {accessToken} + Set-Cookie rt=...
  end
```

### Refresh-token rotation and reuse detection

```mermaid
stateDiagram-v2
  [*] --> Active: issued (login or rotation)
  Active --> Rotated: used → revoked_at set, replaced_by_id → new token
  Active --> Revoked: logout / logout-all / family revoked
  Rotated --> Rotated: used again ≤ 10 s → 401 REFRESH_TOKEN_ROTATED (another tab, harmless)
  Rotated --> FamilyRevoked: used again > 10 s → whole family revoked, 401 REFRESH_TOKEN_REUSED
  Active --> Expired: expires_at passed → 401 REFRESH_TOKEN_EXPIRED
```

Concurrency: a rotation runs `UPDATE … SET revoked_at WHERE id = ? AND revoked_at IS NULL` inside a transaction. When several requests race with the same token, exactly one updates the row. The others get `REFRESH_TOKEN_ROTATED`, and the integration test checks this with 5 parallel requests.

## 5. API reference

All paths are under `/api/v1`. Errors use the Module 0 envelope: `{"error":{"code","message","details?","requestId"}}`.

### POST /auth/register

```http
POST /api/v1/auth/register
Content-Type: application/json

{"email":"Alice@Example.com","password":"correct horse 1","name":"Alice"}
```

```http
HTTP/1.1 201 Created
Set-Cookie: rt=<43 chars>; Path=/api/v1/auth; Expires=Fri, 25 Dec 2026 12:14:35 GMT; HttpOnly; Secure; SameSite=Strict

{"user":{"id":"01a28913-56e3-77cd-a5d1-31100dae0199","email":"alice@example.com","name":"Alice","role":"CUSTOMER","createdAt":"2026-12-18T12:14:35.747Z"},
 "accessToken":"eyJhbGciOiJSUzI1NiIsImtpZCI6Ii4uLiIsInR5cCI6IkpXVCJ9...","tokenType":"Bearer","expiresIn":900}
```

Password rules: 8 or more characters, at most 72 **bytes** (bcrypt's limit; longer passwords are rejected, not silently cut), and at least one letter and one digit (any script). Unknown fields, such as `role`, are rejected.

### POST /auth/login

`{"email","password"}` → 200 with the same body and cookie as registration.

### POST /auth/refresh

```http
POST /api/v1/auth/refresh
Cookie: rt=<token>
X-Requested-With: fetch
Origin: https://shop.example.com
```

→ 200 with a new access token and a **new** `rt` cookie. Without `X-Requested-With`, or with a foreign `Origin`, the response is `403 FORBIDDEN`.

### POST /auth/logout

Same headers as refresh → `204`, and the cookie is cleared. Idempotent.

### POST /auth/logout-all

`Authorization: Bearer <access token>` → `200 {"revokedSessions": 2}`.

### GET /me

`Authorization: Bearer <access token>` → `200 {"user":{...}}`.

### Front-end contract (for the Next.js module)

1. Keep the access token in memory only, never in localStorage.
2. On `401 TOKEN_EXPIRED`, call `/auth/refresh` once and retry the request.
3. On `401 REFRESH_TOKEN_ROTATED`, wait about 100 ms and retry the refresh once; another tab has just rotated the cookie.
4. Any other `REFRESH_TOKEN_*` error means the user must sign in again.
5. On page load, call `/auth/refresh` to restore the session.

## 6. Errors

| Status | Code | When |
|---|---|---|
| 400 | `VALIDATION_FAILED` | Bad email, weak or too-long password, unknown field such as `role`. Lists every problem at once. |
| 401 | `INVALID_CREDENTIALS` | Wrong password **or** unknown email: same body, similar timing. |
| 401 | `UNAUTHORIZED` | No or malformed `Authorization` header. |
| 401 | `TOKEN_EXPIRED` | Access token expired; the client should refresh. |
| 401 | `INVALID_TOKEN` | Bad signature, wrong issuer or audience, `alg:none`, HS256 algorithm confusion, unknown role. |
| 401 | `REFRESH_TOKEN_MISSING` / `_INVALID` / `_EXPIRED` / `_REVOKED` / `_ROTATED` / `_REUSED` | See §4. The cookie is cleared, except on `_ROTATED`. |
| 403 | `FORBIDDEN` | Wrong role, or a CSRF check failed. |
| 409 | `EMAIL_TAKEN` | Registration with an existing email (any case). |
| 429 | `RATE_LIMITED` + `Retry-After` | Rate limit hit **or** account locked (deliberately the same). |
| 503 | `RATE_LIMIT_UNAVAILABLE` | Redis is down; auth endpoints fail closed. |

Startup errors: missing or invalid env vars raise `ConfigError` with a hint to run `keys:generate`. Malformed, short, non-RSA or mismatched keys raise `JwtKeyError`. Both stop the process before it serves any traffic.

## 7. Tests

**Unit tests** (no database):
- `access-token.test.ts`:
  - sign and verify round trip, and the claims and header;
  - expiry checked with FakeClock;
  - wrong audience or issuer, foreign key, tampered payload, `alg:none`, HS256 algorithm confusion, unknown role, garbage input;
  - key loading: bad PEM, mismatched pair, 1024-bit key, EC key.
- `auth-schemas.test.ts`: normalisation; weak passwords; non-Latin passwords; the 72-**byte** limit with multibyte characters; `role` rejected; login has no strength rules.
- `password-hasher.test.ts`: cost, salting, `needsRehash`.
- `auth-middleware.test.ts`: `authenticate` (4 kinds of 401), `optionalAuthenticate`, `requireRole`, CSRF.
- `auth-service.test.ts`, using in-memory repositories:
  - dummy bcrypt check for unknown emails;
  - identical errors for wrong password and unknown email;
  - lockout and unlock;
  - re-hash;
  - rotation, grace window, theft detection, expiry, logout.
- `env.test.ts`: auth defaults, `COOKIE_SECURE` parsing, missing keys, bcrypt cost floor.

**Integration tests** (`integration/auth.test.ts`, real Postgres and Redis, FakeClock):
- Register:
  - 201, cookie attributes (HttpOnly, Secure, SameSite=Strict, Path);
  - bcrypt hash stored, only the SHA-256 of the refresh token stored;
  - case-insensitive duplicate → 409;
  - `role: "ADMIN"` → 400 and nothing stored;
  - all validation errors returned at once.
- Login:
  - success;
  - identical 401 bodies for wrong password and unknown email;
  - lockout → 429 with `Retry-After: 900` even with the correct password, then unlock after 15 min;
  - concurrent failures counted atomically.
- Rate limits:
  - per-email limit counts failures only;
  - unknown emails are limited too;
  - per-IP limit;
  - Redis down → 503.
- Refresh:
  - rotation chain (`replaced_by_id`, same family);
  - grace window → ROTATED and the newer token still works;
  - reuse → REUSED, family revoked, cookie cleared;
  - **5 concurrent refreshes → exactly 1 wins**;
  - expired token; missing cookie;
  - CSRF (no header, foreign Origin).
- Logout (idempotent) and logout-all.
- `/me`: valid token, no token, expired after 15 min and then recovered via refresh.
- Cleanup job.

## 8. Verification

| Check | Result |
|---|---|
| `tsc -p apps/api/tsconfig.json` | 0 errors |
| `eslint .` | 0 problems (module-boundary rule included) |
| Vitest unit | 100/100 |
| Vitest integration | 39/39 (Postgres 16, Redis 7 in Docker) |
| Dev-server smoke test with curl | register 201 with correct cookie flags; wrong password 401; `/me` 200; refresh without CSRF header 403; refresh 200; logout 204; `role` escalation 400 |

The smoke-test user was deleted from the dev database afterwards.

Bug found and fixed while testing: the auth tests left users in the test database, and a later file's SQL constraint test then failed on a duplicate email. The auth suite now cleans up in `afterAll` as well as `beforeEach`.

## 9. Trade-offs

1. **Access token in memory and refresh token in an httpOnly cookie**, rather than both in cookies or both in storage.
   - XSS can use a stolen access token for at most 15 minutes, and can never read the refresh token.
   - CSRF only matters for the cookie endpoints, which are protected by SameSite=Strict, a required custom header and an Origin check.
   - Cost: the client must refresh on page load.
2. **Stateless access tokens.**
   - No database lookup per request, and the Python service can verify tokens on its own.
   - Cost: a role change or `logout-all` reaches already-issued access tokens only when they expire (≤ 15 min).
   - If that becomes unacceptable, add a Redis deny-list keyed by `jti`.
3. **10-second rotation grace window.**
   - Without it, two tabs refreshing at once would look like theft and sign the user out.
   - Cost: a thief who reuses a stolen token within 10 s of the real user's rotation is not detected on that attempt. They still do not get a new token, because only the first request wins.
4. **Registration reveals that an email exists (409).**
   - Hiding it would need email verification ("check your inbox" for both cases), which needs an email provider (A-M1-2).
   - Mitigated by the registration rate limit.
   - Login, the main enumeration target, reveals nothing: same body, dummy bcrypt for timing, and the per-email limit applies to unknown emails too. This is a deliberate, documented exception to AUTH-7.
5. **Lockout returns the same 429 as the rate limit.**
   - A locked account cannot be told apart from a throttled one.
   - Cost: an attacker can lock a known user out for 15 minutes. That is why the threshold (10) is above the per-email limit (5): the rate limit trips first, and lockout only catches slow, distributed guessing.
6. **Fail-closed auth limits.**
   - A Redis outage blocks logins (503) instead of allowing unlimited guessing.
   - Pages that need no login keep working, because the global limiter fails open.
7. **jose** for JWTs (not jsonwebtoken): maintained, typed, ESM-native, runs on Web Crypto. The algorithm is pinned to RS256 in `jwtVerify`.
8. **bcrypt** (not argon2id): argon2id is the stronger modern choice, but bcrypt is mature, widely audited, and needs no tuning of memory parameters per host. Hashes are upgraded on login when `BCRYPT_COST` is raised, and the 72-byte limit is enforced in validation.
