# Module 9 — AI shopping assistant (Python chat service + widget)

Status: **complete**.
- Tests: 40 new Python tests pass (`apps/chat`, pytest). The storefront's `tsc` and `eslint` report no errors.
- Verified live against OpenAI, the running Node API, and Redis:
  - a guest product question was answered with the right colours, stock and price;
  - a follow-up in the same conversation remembered the earlier turns;
  - a guest asking about an order was sent to sign-in or order lookup;
  - an off-topic request was declined;
  - a signed-in customer's order questions ran `get_my_orders` / `get_order` with their own token.
- The reply streams through the Next.js dev rewrite with no buffering: the first event arrives at once and text from about 2.5 s.

This module covers row 9 of the plan in [01-requirements-analysis.md](01-requirements-analysis.md) (BOT-1 to BOT-5) and the chat flow in [02-system-architecture.md §6.3](02-system-architecture.md).

**Decisions (product owner, Module 9):**
- **Module 9 was built before Module 6.** PayPal payments remain skipped for now.
- **The assistant uses OpenAI, not the Claude API.** This replaces decision A10 in the requirements. The model is a setting (`OPENAI_MODEL`, default `gpt-5.4-mini`).

---

## 1. What it does

A chat button sits in the corner of every storefront page. The assistant answers three kinds of question:
- **Products** ("Do you have tote bags? What colours, and are they in stock?"). It searches the live catalog and reads product details: options, per-variant price and stock.
- **Store policies.** It knows the flat shipping fee, tax, the 15-minute hold at checkout and cancelling unpaid orders. It also knows the extra lines in `apps/chat/app/store_policies.md`.
- **Orders, for signed-in customers only.** It can list their recent orders and give the status, items and totals of one order. Guests are sent to `/login` or `/orders/lookup`. Their model is never given the order tools.

It cannot change anything. Every tool is a read-only call to the Node API.

### How a message flows

```mermaid
sequenceDiagram
  participant B as Browser (widget)
  participant N as Next.js / nginx
  participant C as Chat service (FastAPI)
  participant R as Redis
  participant O as OpenAI
  participant A as Node API
  B->>N: POST /api/v1/chat {conversationId?, message} (+ Bearer token if signed in)
  N->>C: same request (rewrite / proxy, no buffering)
  C->>C: CSRF check, verify JWT (RS256 public key) or read chat_session cookie
  C->>R: rate limit (INCR), load conversation, take per-conversation lock
  C-->>B: SSE start {conversationId}
  loop at most 5 tool rounds
    C->>O: chat.completions (stream) system + history + tools
    O-->>C: text deltas and/or tool calls
    C-->>B: SSE delta / status
    C->>A: GET /products… or /orders… (with the user's own token)
    A-->>C: JSON (already authorized by the API)
  end
  C->>R: save history (24 h expiry), release lock
  C-->>B: SSE done
```

### Assumptions (new in this module)

- **A-M9-1 OpenAI replaces Claude (A10).** This was the product owner's decision. The provider sits behind a small `ChatModel` port (`app/llm.py`), so the loop and its tests do not depend on it. The key is read from `OPENAI_SECRET_KEY` (the owner's chosen name) and lives only in the git-ignored `.env`.
- **A-M9-2 Default model `gpt-5.4-mini`.** It is fast and cheap enough for a shop assistant: a typical message uses about 1.8k input tokens and under 100 output tokens. Set `OPENAI_MODEL=gpt-5.5` for higher quality at a higher price per message.
- **A-M9-3 Chat Completions with `reasoning_effort: "none"`.** On the GPT-5.x models, Chat Completions rejects function tools combined with reasoning (HTTP 400, found while building). The bot's work is lookups, not deep reasoning, so the default is `"none"`, which is also the lowest-latency option. Moving to the Responses API would allow reasoning with tools if that is ever needed.
- **A-M9-4 Guests get an anonymous chat session.** This is an httpOnly cookie `chat_session` (random 32 bytes, `SameSite=Lax`, path `/api/v1/chat`, 24 h). Only its SHA-256 hash names the conversation owner.
- **A-M9-5 One owner per conversation.** A conversation started as a guest does not carry over when the user signs in: a new one starts, with the customer's tools. The widget starts a new transcript too. This keeps the tool list and system prompt fixed for the whole of a conversation.
- **A-M9-6 Store policies the bot may quote are explicit.** The prompt lists them. Anything else gets "I'm not sure". `store_policies.md` currently says online payment is not available yet (true until Module 6) and that returns are handled by the shop team. **Update it when Module 6 ships.**
- **A-M9-7 Python 3.12+.** The architecture names 3.12. The development machine has 3.14, which works. The Docker image uses `python:3.12-slim`.

---

## 2. Folder structure

```
apps/chat/
├─ pyproject.toml          dependencies; pytest settings
├─ requirements.lock       pinned versions (used by the Docker image)
├─ Dockerfile
├─ app/
│  ├─ main.py              FastAPI app: POST /api/v1/chat (SSE), /health, /ready, error format, request IDs
│  ├─ config.py            settings (pydantic-settings), read from the environment / root .env
│  ├─ auth.py              RS256 token verification (public key only), guest chat sessions
│  ├─ ratelimit.py         Redis fixed-window limit, fails closed
│  ├─ conversation.py      history in Redis, owner check, trimming, per-conversation lock
│  ├─ agent.py             the tool loop for one message
│  ├─ llm.py               ChatModel port + OpenAI streaming adapter
│  ├─ tools.py             tool definitions, argument validation, API calls, result trimming
│  ├─ api_client.py        httpx client for the Node API
│  ├─ prompts.py           system prompts (guest / customer)
│  ├─ store_policies.md    extra policy lines the bot may quote (edit me)
│  └─ logging_setup.py     JSON logs with the request ID
└─ tests/                  pytest: auth, tools, agent loop, HTTP (fake model, fakeredis, mock API)

apps/web/src/components/chat-widget.tsx   the widget (client component, in the root layout)
apps/web/next.config.ts                   dev rewrite /api/v1/chat → chat service (before the API rewrite)
infra/nginx/shop.conf                     /api/v1/chat → chat service, proxy_buffering off
compose.yaml                              "chat" service (profile app)
```

---

## 3. API

### `POST /api/v1/chat`

Headers: `Content-Type: application/json`, `X-Requested-With` (required, CSRF), `Authorization: Bearer <access token>` (optional, signed-in customers).

```json
{ "conversationId": "70b64350a718175566533f53e684d915", "message": "Is the tote in stock?" }
```

`conversationId` is optional. If it is unknown, expired, or belongs to someone else, a new conversation starts. The response does not say which of these happened.

**Response:** `200 text/event-stream`. Each event is one JSON object:

```
event: start
data: {"conversationId":"70b64350a718175566533f53e684d915","isNew":false}

event: status
data: {"tool":"get_product","label":"Checking product details…"}

event: delta
data: {"text":"Yes, both colours are in stock"}

event: done
data: {}
```

If the reply fails partway (for example, the model provider is down), the stream ends with `event: error` / `{"code":"ASSISTANT_UNAVAILABLE","message":"Sorry, I'm having trouble answering right now. Please try again in a moment."}` (BOT-5). The failed turn is **not** saved, so asking again starts cleanly.

**Errors before the stream starts** use the API's normal format `{ "error": { code, message, details?, requestId } }`:

| Status | Code | When |
|---|---|---|
| 400 | `VALIDATION_FAILED` | Empty message, over 2,000 characters, unknown fields |
| 401 | `TOKEN_EXPIRED` / `UNAUTHORIZED` | A Bearer token that is expired / invalid (the widget refreshes once on `TOKEN_EXPIRED`) |
| 403 | `FORBIDDEN` | Missing `X-Requested-With`, or an `Origin` other than `APP_ORIGIN` |
| 409 | `REQUEST_IN_PROGRESS` | A reply in the same conversation is still being generated |
| 429 | `RATE_LIMITED` | Over 20 messages per 10 minutes (per user, or per IP for guests); `Retry-After` set |
| 503 | `DEPENDENCY_UNAVAILABLE` | Redis unreachable (the limiter fails closed to protect the LLM budget) |

### Tools

| Tool | Calls | Given to | Result sent to the model |
|---|---|---|---|
| `search_products` | `GET /api/v1/products?q&category&minPrice&maxPrice&sort&limit=8` | everyone | name, page path, category, price range, in-stock flag |
| `get_product` | `GET /api/v1/products/:slug` | everyone | description (max 800 chars), options, each variant's price / stock / low-stock |
| `get_my_orders` | `GET /api/v1/orders?limit=10` (user token) | customers | number, status, date, item count, total |
| `get_order` | `GET /api/v1/orders/:orderNumber` (user token) | customers | status, items, totals, status dates. **No email, address or phone** |

Tool arguments are validated with pydantic before any API call: slugs, order-number format, price bounds, no extra fields. A guest's request for an order tool is refused even if the model invents the call. API failures become error results the model can explain ("not responding right now"), not crashes.

---

## 4. Security

| Concern | Control |
|---|---|
| Seeing other people's orders | The bot has no database access. Order tools forward the user's own JWT, and the API's ownership check answers 404 for someone else's order. Guests have no order tools at all |
| Forged identity | RS256 verification with the **public** key only; algorithm pinned; `exp`, `iss`, `aud` checked (an HS256 token signed with the public key is rejected, tested) |
| Forged history | History is stored server-side and tied to an owner. The browser sends only its new message |
| CSRF (guest cookie) | `X-Requested-With` required, `Origin` must be `APP_ORIGIN`, cookie `SameSite=Lax` |
| Prompt injection | Read-only tools; user identity fixed on the server; the prompt treats tool text as data; output rendered as plain text, with only site paths such as `/products/…` linked |
| Personal data sent to OpenAI | Tool results are trimmed (no email, address, phone, payment data). Logs hold sizes, token counts and timings, never message text |
| Cost (risk R1) | 20 messages / 10 min per user or IP; 2,000-character messages; 1,200-token replies; 5 tool rounds; the last 12 exchanges of history; limiter fails closed |
| Secrets | `OPENAI_SECRET_KEY` only in the chat service's environment (git-ignored `.env`); never sent to the browser |

---

## 5. Running it

```bash
# once
cd apps/chat
python -m venv .venv
.venv/Scripts/python -m pip install -r requirements.lock      # Windows (bin/python elsewhere)
.venv/Scripts/python -m pip install pytest pytest-asyncio fakeredis

# run (reads the root .env; needs Redis and the API running)
.venv/Scripts/python -m app.main          # http://127.0.0.1:8000

# tests (no network: fake model, in-memory Redis, mock API)
.venv/Scripts/python -m pytest
```

The storefront reaches it at `/api/v1/chat` through the Next.js rewrite (`CHAT_INTERNAL_URL`, default `http://localhost:8000`). In containers: `docker compose --profile app up -d --build` (set `OPENAI_SECRET_KEY` in `.env`).

**Windows note:** Smart App Control on the development machine blocks the `jiter` 0.20.1 and 0.21.0 DLLs (a dependency of `openai`). `jiter==0.19.0` loads and is pinned in `pyproject.toml` and `requirements.lock`.

---

## 6. Tests (40)

| Area | Covered |
|---|---|
| Auth | Valid token; expired → `TOKEN_EXPIRED`; wrong issuer/audience; HS256 algorithm confusion; garbage; Bearer parsing; guest owner is a hash |
| Tools | Guests never get order tools (even if the model tries); strict schemas; filters converted to cents; one-letter queries dropped; invalid arguments never reach the API; product detail; personal data stripped from orders; someone else's order looks like no order; API down → error result |
| Agent loop | Tool round then answer; history order; last round has no tools; truncated turn never runs half-written tool calls; content filter reply; customer prompt and tools |
| HTTP | Guest SSE + cookie flags; conversation continues for its owner only; signed-in conversation separate from the guest one; order tool uses the customer's token; 401 `TOKEN_EXPIRED`; CSRF; validation; rate limit; one reply at a time; provider failure → polite error, history unchanged; Redis down fails closed; health/ready; request ID passed to the API |

---

## 7. Trade-offs

- **Chat Completions instead of the Responses API:** simpler streaming and a stateless request, but no reasoning together with tools on GPT-5.x (A-M9-3).
- **A fixed-window rate limit** is simpler than a sliding window, but allows a burst at a window boundary. That is acceptable at 20 messages.
- **The lock is released by the stream.** If a browser disconnects before the stream starts, the per-conversation lock lasts until its 120 s expiry.
- **History is trimmed to the last 12 exchanges.** Very long conversations forget their beginning.

## 8. Next steps

- **Module 6 (PayPal):** update `store_policies.md` (online payment becomes available) and consider a `get_order` field for payment status.
- **Module 10:** chat metrics (tokens per message, tool calls, error rate), a load test of the SSE path, and `pip-audit` in CI.
