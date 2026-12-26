# Module 7b — Admin UI (React + Vite)

Status: **complete**.
- Tests: 52 new unit tests in the admin app. The API suites pass with 2 new tests each: 210 unit, 141 integration.
- `tsc`, `eslint` and `vite build` report no errors.
- A browser check ran against both the dev server and the production build (`vite preview`, served with the production Content-Security-Policy). It signed in through the real form, opened every screen, opened the stock dialog and checked new-product validation. It also cancelled a real guest order end to end and confirmed the change in the database. No CSP violations and no script errors were found. The test order was deleted afterwards.

This module is the user interface for the admin API from [10-module-7-admin.md](10-module-7-admin.md). It also covers the admin endpoints of modules 2, 3 and 5.

**Decision (product owner, Module 8):** the admin UI is a separate React single-page app built with Vite. It has no SEO needs, so it has no server rendering.

## 1. What it does

| Screen | Route (under `/admin/`) | API calls |
|---|---|---|
| Sign in / no access | any route when signed out | `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout` |
| Dashboard | `/` | `GET /admin/dashboard/kpis`, `GET /admin/dashboard/top-products?days=7\|30\|90` |
| Orders | `/orders?status=&needsReview=&email=&page=` | `GET /admin/orders` |
| Order detail | `/orders/:orderNumber` | `GET /admin/orders/:n`, `POST /admin/orders/:n/status` |
| Products | `/products?q=&status=&page=` | `GET /admin/products` |
| New product | `/products/new` | `GET /categories`, `POST /admin/products` |
| Edit product | `/products/:id` | `GET`/`PATCH`/`DELETE /admin/products/:id`, `POST /admin/products/:id/variants`, `PATCH /admin/variants/:id` |
| Stock dialog | product page and inventory page | `GET /admin/inventory/variants/:id`, `…/movements`, `POST …/adjustments` |
| Inventory | `/inventory` | `GET /admin/inventory/low-stock` |
| Categories | `/categories` | `GET /categories`, `POST`/`PATCH`/`DELETE /admin/categories/:id` |
| Users | `/users?q=&role=&page=` | `GET /admin/users`, `PATCH /admin/users/:id/role` |

Filters and page numbers live in the URL, so a filtered list can be bookmarked or shared and the Back button works.

### Workflows worth knowing

- **Order actions** are offered only where the state machine allows them ([09-module-5-orders.md](09-module-5-orders.md)):
  - an order awaiting payment can be cancelled;
  - a paid order can be marked shipped, unless it is flagged for review;
  - a shipped order can be marked delivered.

  Each action asks for confirmation and takes an optional note, which is stored in the order history. The API enforces the same rules. A 409 response offers to reload the order.
- **New product:**
  - Options such as `Size: S, M, L` produce the variant grid automatically.
  - Values the admin has already typed are kept when the options change.
  - SKUs are suggested from the product name and options (for example `WOOL-BEANIE-OAT`) and follow later renames, unless the admin edited them.
  - Errors found by the browser and errors returned by the API use the same field paths (`variants.0.priceCents`), so both appear beside the same input.
- **Edit product:**
  - Saving sends only the fields that changed (`PATCH` rejects an empty body).
  - Delete asks the admin to type the product's slug to confirm, and suggests hiding the product as the reversible alternative.
- **Stock:** the admin enters either a change (`+20`, `-3`) or a counted quantity; a count becomes a change automatically.
  - The form sends `expectedStockOnHand`, the level the admin was looking at. If a sale changed the stock in the meantime, the API answers `409 STOCK_CHANGED` and the dialog reloads the level. It never applies a change to a number nobody saw.
  - The last 8 stock movements are shown in the dialog.
- **Roles:** the admin's own row has no role button. The API also blocks self-changes and demoting the last admin. A demoted admin is signed out everywhere, and their current access token stops working within 15 minutes.

### Design

- **Brand:** the same tokens as the storefront: deep green accent, warm neutrals and brass highlights.
- **Type:** the system font stack, so there's no web-font download. Numbers use lining, tabular figures; Georgia's old-style figures were rejected for numbers because "0" reads like "o".
- **Layout:** a fixed sidebar that becomes a top bar below 860 px. Wide tables scroll horizontally on small screens.
- **Status:** status pills always carry a text label; colour only supports it.
- **Dashboard charts:**
  - Orders by status is a single series, so it uses one accent hue. Bars are anchored at zero with 4 px rounded ends, and every bar shows its value.
  - The list doubles as the table view, and each row links to the filtered order list.
  - Top products is a table with inline revenue bars.
- **Dialogs** use the native `<dialog>` element. It provides focus trapping, closing with Escape and an inert background, with no extra library.
- **Accessibility:**
  - every input has a label;
  - errors are linked to their inputs with `aria-describedby` and `aria-invalid`;
  - there is a skip link, visible focus rings, and support for `prefers-reduced-motion`.

## 2. Folder structure

```
apps/admin/
├─ index.html                 noindex, referrer policy, favicon
├─ vite.config.ts             base /admin/, dev proxy (/api → API, /images → storefront), port, preview CSP
├─ vitest.config.ts  tsconfig.json  .env.development (VITE_STORE_URL)
├─ public/favicon.svg
├─ src/
│  ├─ main.tsx  app.tsx       router (createBrowserRouter, basename /admin) + session gate
│  ├─ styles.css              admin design system
│  ├─ components/
│  │  ├─ layout.tsx           sidebar, user menu, sign out
│  │  ├─ ui.tsx               PageHeader, Pill/StatusPill, Alert, ErrorState, EmptyState, SkeletonRows,
│  │  │                       Pagination (+ usePageParam), Field, Modal (<dialog>), Spinner, Icon
│  │  └─ stock-dialog.tsx     restock / correct stock, movement history
│  ├─ pages/                  dashboard, orders, order-detail, products, product-new, product-edit,
│  │                          inventory, categories, users, login (+ no access), not-found (+ route error)
│  └─ lib/
│     ├─ api.ts               fetch wrapper: same origin, Bearer token, X-Requested-With, refresh-and-retry, ApiError
│     ├─ session.ts  hooks.ts in-memory session store; useSession, useApi (abortable GET), useMutation
│     ├─ types.ts             API response shapes
│     ├─ format.ts            money (integer cents ⇄ "12.50"), dates, status labels and tones
│     ├─ orders.ts            admin actions from the order state
│     ├─ product-form.ts      options → variant matrix, SKU suggestions, create body + validation
│     ├─ product-edit.ts      changed-fields PATCH body
│     ├─ stock.ts             adjustment form → delta + expectedStockOnHand
│     └─ categories.ts        category tree → <select> options
└─ test/admin-rules.test.ts   (52)

infra/nginx/shop.conf         reference single-origin config: /, /api/, /admin/ (static, SPA fallback, CSP)
```

API changes:
- `ADMIN_DEV_ORIGINS` is added in `config/env.ts`, `auth.routes.ts` and `container.ts`.
- Two unit tests cover it in `env.test.ts`, and two integration tests in `auth.test.ts`.

The admin app imports nothing from `apps/api` or `apps/web`.

## 3. Origin, cookies and CSRF

| | Production | Development |
|---|---|---|
| Admin app | `https://shop.example/admin/` (nginx, static `dist/`) | `http://localhost:5173/admin/` (Vite) |
| API calls | same origin `/api/v1/…` | Vite proxies `/api` to `:4000` |
| `Origin` on sign-in, refresh and logout | `APP_ORIGIN`, accepted | `http://localhost:5173`, accepted only if listed in `ADMIN_DEV_ORIGINS` |
| Refresh cookie `rt` | first-party, `SameSite=Strict`, path `/api/v1/auth` | same (cookies ignore ports, so it is first-party on localhost) |

**Why a setting instead of a proxy trick.** Vite's proxy could overwrite the `Origin` header, but that would silently switch off a security check. With `ADMIN_DEV_ORIGINS` the API trusts the extra origin explicitly. The setting has three limits:
- only the cookie routes (sign-in, refresh, logout) accept the extra origin; cart and order writes still reject it (tested);
- the API refuses to start with `ADMIN_DEV_ORIGINS` set when `NODE_ENV=production` (tested);
- admin endpoints themselves use the Bearer token, so they need no CSRF check.

**Shared session (assumption A-M7b-2).** The storefront and the admin share one origin, so they share the refresh cookie. Signing in on one signs you in on the other, as the same user.

**Content-Security-Policy.**
- The admin policy is `script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'`.
- The Vite build emits no inline scripts or styles. Only style *attributes* are needed, for bar widths.
- `vite preview` sends the same header, so CSP problems show up before a deploy.

## 4. Example: what the screens send

Restock 20 units of a variant that showed 12 on hand:

```http
POST /api/v1/admin/inventory/variants/6f1c…/adjustments
Authorization: Bearer eyJ…
Content-Type: application/json
X-Requested-With: XMLHttpRequest

{ "delta": 20, "reason": "RESTOCK", "note": "PO-1042", "expectedStockOnHand": 12 }
```

`201 { "stock": { "stockOnHand": 32, "available": 32, … }, "movement": { "delta": 20, "stockAfter": 32, … } }`. If a sale happened first, the response is:

`409 { "error": { "code": "STOCK_CHANGED", "message": "The stock changed since you last loaded it. Reload and try again.", "details": { "currentStockOnHand": 11 } } }`

The dialog then shows *Load the current stock*.

Cancel an order from the order page:

```http
POST /api/v1/admin/orders/ORD-ZETBKJW3/status
{ "status": "CANCELLED", "note": "Customer asked to cancel" }
```

The response is `200 { "order": { "status": "CANCELLED", "history": [ …, { "toStatus": "CANCELLED", "actor": "ADMIN", "note": "Customer asked to cancel" } ] } }`.

## 5. Error handling

| Situation | What the admin sees |
|---|---|
| `400 VALIDATION_FAILED` | The message beside each field: details are mapped by path (`variants.0.sku`). |
| `409` conflicts (`SLUG_TAKEN`, `SKU_TAKEN`, `STOCK_CHANGED`, `INVALID_STATE_TRANSITION`, `LAST_ADMIN`, `CATEGORY_HAS_CHILDREN`, …) | The API's message in an alert; where useful, a *reload* button. |
| `401 TOKEN_EXPIRED` | Silent refresh, then the request is retried once. |
| Other `401` | Signed out locally; the sign-in screen appears. |
| `403` (not an admin) | Sign-in with a customer account shows *no admin access* and signs out. |
| `404` | "Not found" with no retry button. |
| `429 RATE_LIMITED` on sign-in | "Too many attempts. Wait a few minutes." |
| Network failure | "Could not reach the server" with *Try again*; the session is kept. |
| Render error | A route error boundary with a reload link; details go to the console only. |

Rules that apply everywhere:
- A pending write disables its button, so a double click cannot send it twice.
- An older GET response never overwrites a newer one, because the previous request is aborted.

## 6. Tests

`apps/admin/test/admin-rules.test.ts` (52 tests) covers the logic that decides what is sent to the API:

- **money parsing:** integer cents with no floating point (`"0.29"` → 29), invalid input rejected, round-trip with the input format;
- **SKU suggestions:** always match the API's SKU pattern and length;
- **variant matrix:** combinations, typed values kept when options change, SKUs following renames;
- **new-product body:** errors reported under the API's own field paths;
- **edit form:** sends only changed fields, ignores whitespace-only edits, sends `null` for a removed category;
- **stock form:** change versus count, `expectedStockOnHand` always sent, all rule errors;
- **order actions** for every status, including blocked shipping while under review;
- `ApiError.fieldErrors`, `queryString`, labels and tones, and category ordering.

UI behaviour was checked in a real browser (§7) rather than with component tests. Playwright end-to-end tests are a listed next step.

## 7. Verification (this machine)

- Headless Edge was driven over the DevTools protocol by a scratch script; the credentials were read from `.env` and never printed. It covered:
  - sign-in through the form;
  - a session restored by refresh on every full page load;
  - all screens at 1440 px and 600 px;
  - the stock dialog and new-product validation;
  - a guest order created through the storefront, then cancelled from the admin with a note. The database showed `CANCELLED`, actor `ADMIN`, with the note. The test order was deleted.
- On the production build with the production CSP, the only failed request is the expected `401` from the first session-restore attempt.
- Ports 5173 and 5174 were taken by unrelated projects on this machine. The dev server ran with `ADMIN_DEV_PORT=5180`, and `http://localhost:5180` was added to `ADMIN_DEV_ORIGINS` in the local `.env`.

## 8. Assumptions

- **A-M7b-1:** in production the admin is served at `/admin/` on `APP_ORIGIN` by nginx (`infra/nginx/shop.conf`). **This config has not been run here:** nginx isn't installed.
- **A-M7b-2:** the storefront and the admin share the session cookie (same origin). Separate admin sessions would need a separate origin and cookie, and they aren't needed yet.
- **A-M7b-3:** product images are URLs (https or site paths). There is no upload; file upload and storage are out of scope until a storage service is chosen.
- **A-M7b-4:** "Search" on products matches the name only, and on orders the exact email, because that is what the API offers.
- **A-M7b-5:** dashboard figures are cached by the API for 60 s, and the page says so.

## 9. Trade-offs

- **No data library** (TanStack Query and similar): two small hooks cover abortable GETs and guarded writes. The cost is no shared cache between screens; each screen loads fresh, which suits an admin tool.
- **No UI kit:** plain CSS and native `<dialog>` keep the bundle at 118 kB gzipped and avoid another dependency to audit. The cost is hand-written components.
- **One JavaScript bundle**, no route-level code splitting: simple caching. It is worth splitting if the app grows.
- **The storefront's ISR cache** shows catalog changes within 60 s, not instantly. The UI says so. Instant updates need `revalidateTag` from the API, which is a next step.

## 10. Running it

```bash
# API with ADMIN_DEV_ORIGINS=http://localhost:5173 in .env, storefront on :3000
npm run dev -w apps/admin                  # http://localhost:5173/admin/
ADMIN_DEV_PORT=5180 npm run dev -w apps/admin   # if 5173 is taken (add its origin to ADMIN_DEV_ORIGINS)
npm run build -w apps/admin                # dist/ for nginx; `npm run preview -w apps/admin` to check it with the CSP
npm test -w apps/admin
```

## 11. Next steps

- Playwright end-to-end tests for the admin flows: sign-in, restock, ship and cancel, create product.
- On-demand storefront revalidation after catalog writes (`revalidateTag`).
- Image upload once a storage service is chosen.
- Shipping notes (tracking number) as a structured field, once fulfilment is integrated.
