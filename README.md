# AI E-commerce

A full-stack online shop with a storefront, an admin dashboard and an AI shopping assistant that answers questions about products, store policies and orders.

> **Status:** online payment is not built yet. Checkout creates an order and holds its stock for 15 minutes; if it isn't paid by then, the order expires and the stock is released.

## Features

**Storefront**
- Product search, categories, sorting and price filters
- Product variants (such as size and colour) with live stock
- Cart and checkout for guests and signed-in customers
- Order history, order cancellation and guest order lookup

**Admin dashboard**
- Sales figures, top products and low-stock counts
- Product, category and image management, including bulk product creation
- Stock adjustments with a full history
- Order status updates and user roles

**AI assistant**
- Chat button on every storefront page, with replies streamed as they are written
- Looks up products and prices in the live catalog
- Tells signed-in customers about their own orders
- Read-only: it cannot change orders, carts or stock

## How it fits together

| Folder | What it is | Built with | Local address |
|---|---|---|---|
| `apps/web` | Storefront | Next.js, React | http://localhost:3000 |
| `apps/admin` | Admin dashboard | React, Vite | http://localhost:5173/admin/ |
| `apps/api` | API and background worker | Node.js, Express, Prisma | http://localhost:4000 |
| `apps/chat` | AI assistant | Python, FastAPI, OpenAI | http://localhost:8000 |
| `infra` | Database setup and nginx config | | |
| `docs` | Requirements, architecture and a guide to each module | | |

PostgreSQL 16 and Redis 7 run in Docker.

## Before you start

Install:

- [Node.js](https://nodejs.org/) 24 or newer
- [Docker Desktop](https://www.docker.com/products/docker-desktop/) (or Docker Engine with Compose), and make sure it is running
- [Python](https://www.python.org/) 3.12 or newer, for the AI assistant
- An [OpenAI API key](https://platform.openai.com/api-keys), for the AI assistant. OpenAI charges for usage.

The shop works without Python and an OpenAI key. Only the chat will be unavailable.

## Setup

You only need to do this once.

### 1. Get the code

```bash
git clone https://github.com/arifyourdev/AI-E-commerce.git
cd AI-E-commerce
npm ci
```

### 2. Create your settings file

```bash
cp .env.example .env
```

Generate the keys that sign login tokens:

```bash
npm run keys:generate -w @shop/api
```

This prints two lines, starting with `JWT_PRIVATE_KEY_BASE64=` and `JWT_PUBLIC_KEY_BASE64=`. In `.env`, replace the two empty lines of the same names with them.

Also in `.env`:

- set `OPENAI_SECRET_KEY` to your OpenAI key, if you want the AI assistant
- change `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` if you want a different admin login

Never commit `.env`. It is already git-ignored.

### 3. Start and fill the database

```bash
npm run infra:up
npm run db:generate -w @shop/api
npm run db:deploy -w @shop/api
npm run db:seed -w @shop/api
```

These start PostgreSQL and Redis, generate the database client, create the tables, and add an admin user and sample products.

### 4. Install the AI assistant (optional)

macOS or Linux:

```bash
cd apps/chat
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.lock
```

Windows (PowerShell):

```powershell
cd apps/chat
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements.lock
```

## Run the app

Make sure Docker is running and the database is up (`npm run infra:up`). Then open a separate terminal for each part, starting in the project's root folder:

| Part | Command |
|---|---|
| API | `npm run dev -w @shop/api` |
| Background worker | `npm run dev:worker -w @shop/api` |
| Storefront | `npm run dev -w @shop/web` |
| Admin dashboard | `npm run dev -w @shop/admin` |
| AI assistant (macOS, Linux) | `cd apps/chat`, then `.venv/bin/python -m app.main` |
| AI assistant (Windows) | `cd apps/chat`, then `.venv\Scripts\python -m app.main` |

Then open:

- **Storefront:** http://localhost:3000
- **Admin:** http://localhost:5173/admin/, signing in with `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` from your `.env`

The sample products use placeholder pictures. You can upload real ones in the admin dashboard.

To stop, press `Ctrl+C` in each terminal, then run `npm run infra:down`. Your data is kept.

## View the database

```bash
cd apps/api
npx prisma studio
```

This opens a table browser. Changes you make there are saved to your local database.

## Tests

From the root folder, with the database running:

```bash
npm test
npm run typecheck
npm run lint
```

For the AI assistant, from `apps/chat` (on Windows, use `.venv\Scripts\python`):

```bash
.venv/bin/python -m pip install pytest pytest-asyncio fakeredis
.venv/bin/python -m pytest
```

These tests don't call OpenAI, so they cost nothing.

## Troubleshooting

| Problem | Fix |
|---|---|
| `failed to connect to the docker API` | Start Docker Desktop and wait until it is ready. |
| `Invalid environment configuration` when the API starts | A value in `.env` is missing or wrong; the message names it. Usually the JWT keys from step 2. |
| Port 5433 or 6379 is in use | Change `POSTGRES_HOST_PORT` or `REDIS_HOST_PORT` in `.env`, and the same port in `DATABASE_URL` or `REDIS_URL`. |
| Port 5173 is in use | Set the environment variable `ADMIN_DEV_PORT` (for example `5180`) in the admin terminal, set `ADMIN_DEV_ORIGINS=http://localhost:5180` in `.env`, and restart the API. |
| Port 8000 is in use | Set `CHAT_PORT` (for example `8001`) in `.env`, and set the environment variable `CHAT_INTERNAL_URL=http://localhost:8001` in the storefront terminal. |
| Chat says "Sorry, I'm having trouble answering right now" | Check that the AI assistant is running and `OPENAI_SECRET_KEY` is valid. |

To set an environment variable for one terminal, use `export NAME=value` on macOS or Linux, or `$env:NAME="value"` in PowerShell.

## Learn more

- [Requirements](docs/01-requirements-analysis.md)
- [System architecture](docs/02-system-architecture.md)
- [Database schema](docs/03-database-schema.md)
- Module guides: [foundation](docs/04-module-0-foundation.md), [sign-in](docs/05-module-1-auth.md), [catalog](docs/06-module-2-catalog.md), [inventory](docs/07-module-3-inventory.md), [cart](docs/08-module-4-cart.md), [orders](docs/09-module-5-orders.md), [admin API](docs/10-module-7-admin.md), [storefront](docs/11-module-8-storefront.md), [admin dashboard](docs/12-module-7b-admin-ui.md), [AI assistant](docs/13-module-9-chat.md)

## License

Released under the [MIT License](LICENSE).
