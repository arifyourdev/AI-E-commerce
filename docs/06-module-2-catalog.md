# Module 2 — Catalog (categories, products, variants, cache)

Status: **complete**. 129 unit tests and 66 integration tests pass across all modules (29 unit and 27 integration tests are new). `tsc` and `eslint` report no errors. A smoke test against the dev server with the seed data passed.

This module covers PROD-1..PROD-6 from [01-requirements-analysis.md](01-requirements-analysis.md) and the catalog rows of the caching design in [02-system-architecture.md §10](02-system-architecture.md).

## 1. What it does

| Capability | How |
|---|---|
| Categories | One level deep (PROD-2): top-level categories, each with optional sub-categories. Public tree; admin create, update and delete. |
| Products | Admin creates a product **with** its options, variants, initial stock and images in one transaction. Products are only ever soft-deleted, so order history keeps working. |
| Variants (PROD-6) | Up to 3 option types (e.g. Size, Colour), each variant with a unique SKU, price in cents and optional compare-at price. A unique index on `(product_id, option_signature)` makes a duplicate combination impossible. A variant can add a new option value later (e.g. size XL). |
| Listing (PROD-3) | Filters: category (including its sub-categories), price range, case-insensitive partial-name search (`pg_trgm`). Sorts: relevance, newest, price, name. Pages of up to 100. |
| Detail (PROD-4) | By slug. Only active variants are shown, each with **live** `inStock` and `lowStock` flags. Stock numbers are never exposed publicly. |
| Caching (PROD-5) | Redis, keyed by a generation number. Any admin write makes every cached catalog page stale at once. If Redis is down, reads go to Postgres. |
| Initial stock | Recorded as an `INITIAL_STOCK` inventory movement with the admin's user ID (INV-2). Later stock changes belong to Module 3. |

### Assumptions (new in this module)

- **A-M2-1** One currency (USD). Prices are integer cents everywhere; the front end formats them. Several currencies would need a `currency` column and per-currency price lists.
- **A-M2-2** Images are URLs: an `https://` CDN URL or a path on the shop's own origin (`/images/...`). Uploading files is not part of the brief; adding it later only changes how admins get a URL.
- **A-M2-3** A product's option *types* are fixed when it is created. New *values* can be added at any time. Adding a new option type later would leave every existing variant incomplete, so it is not supported; the admin creates a new product instead.
- **A-M2-4** Search covers product names only (PROD-3). Searching descriptions or ranking by sales can be added to the same query later.

## 2. Folder structure (new and changed)

```
apps/api/src/
├── common/
│   ├── cache/cache.ts                  + setIfAbsent (SET NX) on CachePort
│   └── db/prisma.ts                    + uniqueViolationIndex(err): which unique index was violated
├── container.ts                        wires the catalog; public router at /, admin router at /admin
└── modules/catalog/
    ├── catalog.utils.ts                slugify, optionSignature (also used by the seed), escapeLike
    ├── catalog.types.ts                response shapes (public and admin)
    ├── catalog.schemas.ts              Zod: list query, product/variant/category bodies, cross-field rules
    ├── catalog.errors.ts               SLUG_TAKEN, SKU_TAKEN, VARIANT_EXISTS, … + toCatalogConflict
    ├── catalog.cache.ts                generation-based cache (see §4)
    ├── category.repository.ts          Prisma; advisory lock for tree changes
    ├── product.repository.ts           listing SQL (trigram, price overlap), detail, writes, row locks
    ├── catalog.service.ts              public reads (cached) + live stock merge
    ├── catalog-admin.service.ts        admin writes (transactions, invalidation after commit)
    ├── catalog.controller.ts           CatalogController + CatalogAdminController
    ├── catalog.routes.ts               public and admin routers
    └── index.ts
apps/api/prisma/seed.ts                 now imports optionSignature from the catalog (one rule)
apps/api/test/unit/                     catalog-utils, catalog-schemas, catalog-cache
apps/api/test/integration/catalog.test.ts
```

Admin routes reuse `authenticate` and `requireRole("ADMIN")` from Module 1, through `auth/index.js`.

## 3. Data rules and where they are enforced

| Rule | Request schema | Service | Database |
|---|---|---|---|
| Slug format `a-z0-9` with single dashes | ✔ | — | CHECK |
| Slug unique | — | — | UNIQUE → `409 SLUG_TAKEN` |
| SKU unique | duplicates within the request | pre-check names the SKUs | UNIQUE → `409 SKU_TAKEN` |
| Option combination unique per product | duplicates within the request | — | UNIQUE(product_id, option_signature) → `409 VARIANT_EXISTS` |
| Variant gives one value for each option | ✔ (create) | ✔ (add variant) → `422 VARIANT_OPTIONS_MISMATCH` | — |
| compare-at > price | ✔ | ✔ against the **stored** price, under a row lock | CHECK |
| Category depth ≤ 1 | — | ✔ under an advisory lock | CHECK (not its own parent) |
| Price range = min/max of active variants | — | recomputed in the same transaction | CHECK min ≤ max |
| Prices ≥ 0 and integers | ✔ | — | CHECK |

The unique indexes are the real guard. The pre-checks only give better messages. Two admins saving the same slug at the same moment get one `201` and one `409`; an integration test checks this.

## 4. Caching

```
catalog:gen                          → 1797597707968   (no expiry)
catalog:g1797597707968:categories    → category tree      TTL 1 h
catalog:g1797597707968:list:<hash>   → one listing page   TTL 60 s
catalog:g1797597707968:product:<slug>→ product, no stock  TTL 5 min
```

How it works:
- **Reading.** Read `catalog:gen`, then read or fill `catalog:g{gen}:…`.
- **Writing.** Commit the transaction, then `INCR catalog:gen`. Every old key is now unreachable and expires on its own.
- **Why a generation, not deletes.** A listing page can contain any product, so there is no list of keys to delete. The generation also removes a race. Without it, a reader that loaded data just *before* a write commits could store that old data *after* the write's delete, and it would stay for a full TTL. With a generation, the reader stores it under the old number, where nobody looks. A unit test reproduces this sequence.
- **Starting value.** The counter starts at the current time in milliseconds, not 0. If Redis loses the counter (a flush, or eviction), the new numbers cannot collide with leftover keys.
- **Not cached:** a `null` result for an unknown slug, so requests for random URLs cannot fill Redis. Stock on the detail page is not cached either: one indexed query per request.
- **Redis down:** every read goes to Postgres. An invalidation that fails is logged; pages may then be stale until their TTL ends, which is at most 5 minutes.
- **HTTP caching:** `Cache-Control: public, max-age=60` on listings and categories, `max-age=15` on detail, and `no-store` on all admin responses.

## 5. API reference

All paths are under `/api/v1`. Errors use the standard envelope `{"error":{"code","message","details?","requestId"}}`.

### Public

#### GET /categories

```json
{"categories":[{"id":"01a288c3-…","slug":"apparel","name":"Apparel","position":0,
  "children":[{"id":"…","slug":"tees","name":"Tees","position":0}]}]}
```

#### GET /products

Query parameters:

| Param | Meaning |
|---|---|
| `q` | 2–100 characters; case-insensitive partial match on the name. `%` and `_` are matched literally. |
| `category` | Category slug; includes its sub-categories. |
| `minPrice`, `maxPrice` | Cents. A product matches if **any** of its active variants is in the range. |
| `sort` | `relevance` (the default when `q` is given; needs `q`), `newest` (the default otherwise), `price_asc`, `price_desc`, `name`. |
| `page` | 1–100. |
| `limit` | 1–100, default 24. |

```http
GET /api/v1/products?category=kitchen&sort=price_asc&limit=2
```

```json
{"items":[{"id":"01a288c3-f520-…","slug":"stoneware-mug","name":"Stoneware Mug",
   "category":{"slug":"kitchen","name":"Kitchen"},
   "priceRange":{"minCents":1499,"maxCents":1499},
   "image":{"url":"/images/products/stoneware-mug.jpg","alt":"Stoneware Mug"},
   "inStock":true}],
 "page":1,"limit":2,"hasMore":true}
```

`hasMore` comes from fetching `limit + 1` rows, so no `COUNT(*)` runs on every page.

#### GET /products/:slug

```json
{"product":{"id":"…","slug":"classic-tee","name":"Classic Tee","description":"Heavyweight 100% cotton…",
  "category":{"id":"…","slug":"apparel","name":"Apparel"},
  "images":[{"url":"/images/products/classic-tee.jpg","alt":"Classic Tee"}],
  "options":[{"name":"Size","values":["S","M","L"]},{"name":"Colour","values":["Black","White"]}],
  "priceRange":{"minCents":1999,"maxCents":2199},
  "variants":[{"id":"…","sku":"TEE-BLK-S","options":{"Size":"S","Colour":"Black"},
               "priceCents":1999,"compareAtPriceCents":null,"inStock":true,"lowStock":false}]}}
```

`404 PRODUCT_NOT_FOUND` is returned for unknown, inactive or deleted products, and for products with no active variant.

### Admin

Every admin route needs `Authorization: Bearer <access token>` with role `ADMIN`. Without a token the response is `401`; with another role it is `403`.

#### POST /admin/products → 201

The response includes a `Location` header.

```json
{"name":"Classic Tee","description":"Soft cotton tee.","categoryId":"01a288c3-…",
 "images":[{"url":"https://cdn.example.com/tee.jpg","alt":"Tee"}],
 "options":[{"name":"Size","values":["S","M","L"]},{"name":"Colour","values":["Black","White"]}],
 "variants":[
   {"sku":"TEE-S-BLK","options":{"Size":"S","Colour":"Black"},"priceCents":1900,"initialStock":10},
   {"sku":"TEE-M-BLK","options":{"Size":"M","Colour":"Black"},"priceCents":2100,"compareAtPriceCents":2500,"initialStock":2}]}
```

Notes:
- The slug defaults to a slug made from the name.
- SKUs are stored in upper case.
- Option names and values are matched without regard to case.
- A product without `options` has exactly one variant.

The response is the admin view: the same shape as the public detail, plus `isActive`, `deletedAt`, timestamps, inactive variants, and, per variant, `stockOnHand`, `stockReserved`, `available` and `lowStockThreshold`.

#### Other admin routes

| Route | Body | Result |
|---|---|---|
| `GET /admin/products` | — | `?q&status=active\|inactive\|deleted&page&limit`. Without `status`: everything that is not deleted. |
| `GET /admin/products/:id` | — | Admin view. |
| `PATCH /admin/products/:id` | Any of `name, slug, description, categoryId, isActive, images` | `images` replaces the whole list. |
| `DELETE /admin/products/:id` | — | `204`. Soft delete; a second call returns `404`. |
| `POST /admin/products/:id/variants` | `{"sku":"TEE-XL-BLK","options":{"Size":"XL","Colour":"Black"},"priceCents":2600,"initialStock":3}` | `201` with the product. `XL` is added to Size if it is new. |
| `PATCH /admin/variants/:id` | Any of `sku, priceCents, compareAtPriceCents (null clears it), lowStockThreshold, isActive` | `200` with the product; the price range is recomputed. |
| `POST /admin/categories` | `{"name":"Tees","parentId":"…","slug?":"…","position?":0}` | `201`. |
| `PATCH /admin/categories/:id` | Any of `name, slug, parentId, position` | `200`. |
| `DELETE /admin/categories/:id` | — | `204`. Its products become uncategorised. |

Deactivating a variant hides it, and deactivating all of a product's variants hides the product. Variants are never deleted, because order lines point at them.

## 6. Errors

| Status | Code | When |
|---|---|---|
| 400 | `VALIDATION_FAILED` | Bad query or body; every problem is listed (e.g. `limit`, `minPrice` and `sort` at once). |
| 401 / 403 | `UNAUTHORIZED`, `TOKEN_EXPIRED`, `FORBIDDEN` | Admin routes without a token or without the ADMIN role. |
| 404 | `PRODUCT_NOT_FOUND`, `VARIANT_NOT_FOUND`, `CATEGORY_NOT_FOUND` | The record in the URL does not exist, or the product is deleted. |
| 409 | `SLUG_TAKEN` | Product or category slug already used. |
| 409 | `SKU_TAKEN` | `details.skus` lists the taken SKUs when known. |
| 409 | `VARIANT_EXISTS` | The product already has a variant with these options. |
| 409 | `CATEGORY_HAS_CHILDREN` | Deleting a category that still has sub-categories. |
| 422 | `SLUG_REQUIRED` | No slug can be made from the name (e.g. "茶具"); send one. |
| 422 | `CATEGORY_NOT_FOUND` | `categoryId` or `parentId` in the **body** does not exist. |
| 422 | `CATEGORY_TOO_DEEP`, `CATEGORY_IS_PARENT` | The change would create a second level. |
| 422 | `PRODUCT_HAS_NO_OPTIONS` | Adding a variant to a product created without options. |
| 422 | `VARIANT_OPTIONS_MISMATCH` | `details.expected` lists the option names. |
| 422 | `COMPARE_AT_PRICE_TOO_LOW` | After the change, compare-at would not be above the price. |

## 7. Tests

**Unit tests:**
- `catalog-utils.test.ts`: slugs (accents, symbols, non-Latin names, length); `optionSignature` (order and case); LIKE escaping.
- `catalog-schemas.test.ts`:
  - defaults; one variant without options; missing or unknown option values;
  - duplicate SKUs, combinations, option names and values;
  - compare-at rule;
  - image URLs: `http:`, `javascript:`, `//host` and `data:` are rejected; https and `/path` are accepted;
  - slug and SKU formats; unknown fields; negative and fractional prices;
  - list-query coercion, limits and cross-field rules; repeated parameters rejected.
- `catalog-cache.test.ts`:
  - time-based start; invalidation;
  - **the slow-reader race** (an old value cannot reach the new generation);
  - `null` not cached; Redis down; query hashing.

**Integration tests** (`catalog.test.ts`, real Postgres and Redis):
- Admin access: 401, 403, `no-store`.
- Categories:
  - tree order and the public endpoint;
  - depth rules, slug conflict, delete with children;
  - non-Latin name → `SLUG_REQUIRED`.
- Product creation:
  - options, variants, price range;
  - `INITIAL_STOCK` movements with the actor (none for a stock of 0).
- Conflicts:
  - slug and SKU → 409, and nothing is created;
  - **two simultaneous creates with the same slug → one 201, one 409**;
  - unknown category → 422;
  - several validation errors returned at once.
- Listing:
  - visibility (inactive, no active variant); newest order; summary fields;
  - category including sub-categories; price-range overlap;
  - search: case-insensitive, partial word, `%` and `_` matched literally;
  - all sorts; pagination; query validation.
- Detail:
  - live stock flags with no stock numbers;
  - a stock change shows up at once while the product itself is cached;
  - 404 for unknown, inactive and deleted products.
- Cache:
  - a change made directly in the database is not seen (proves the cache);
  - an admin write is seen at once;
  - Redis down → served from Postgres.
- Updates:
  - fields, image replacement, slug conflict, 404;
  - add a variant with a new option value;
  - option mismatch, duplicate combination, product without options;
  - price-range upkeep, including deactivation hiding the product;
  - compare-at checked against the stored price; SKU conflict on update.
- Admin listing by status; repeated delete → 404.

## 8. Verification

| Check | Result |
|---|---|
| `tsc -p apps/api/tsconfig.json` | 0 errors |
| `eslint .` | 0 problems |
| Vitest unit | 129/129 |
| Vitest integration | 66/66 |
| `npm run db:seed` (now importing `optionSignature` from the catalog) | runs; existing data left unchanged |
| Dev-server smoke test | categories, listing, search, detail with stock flags, admin 401 without token, admin list with `no-store`, admin create → visible in public search at once |

Found and fixed during the smoke test: the seed stores images as root-relative paths (`/images/...`), but the first version of the schema accepted only `https://` URLs, so an admin could not have saved those products again. The schema now accepts https URLs **or** paths starting with `/`, and still rejects `http:`, `javascript:`, `data:` and `//host`.

The smoke-test product was removed from the dev database afterwards.

## 9. Trade-offs

1. **Offset pagination, capped at page 100, not keyset (cursor) pagination.**
   - Simple to use with five sort orders and gives page numbers for the UI.
   - The cap bounds the cost of deep pages at 10,000 skipped rows.
   - Keyset pagination would be faster for very deep paging, but needs a different cursor per sort order.
2. **One cache generation for the whole catalog.**
   - Correct and simple: no stale pages after a write, and no race.
   - Cost: any product edit clears every cached catalog page. That suits a catalog that is read far more often than it is written.
   - Cost: one extra Redis `GET` per catalog request.
3. **Live stock on the detail page, a cached flag in listings.**
   - The page where shoppers choose a variant is always exact, for one cheap indexed query.
   - Listing badges may be up to 60 s old.
   - Neither is used for decisions: cart and checkout read Postgres (Modules 4 and 5).
4. **Denormalised `min_price_cents` / `max_price_cents` on products.**
   - Price filters and sorts need no join to variants.
   - They are recomputed in the same transaction as every variant change, and a CHECK keeps min ≤ max.
5. **Raw SQL for the listing (`Prisma.sql`, always parameterised).**
   - Needed for trigram `similarity()` ranking, `ILIKE … ESCAPE`, a LATERAL join for the first image, and an `EXISTS` stock flag in one round trip.
   - User input is only ever passed as a parameter. Sort orders come from a fixed list of SQL fragments.
6. **No stampede protection.** When a hot key expires, a few concurrent requests may all query Postgres once. With 60–300 s TTLs and indexed queries this is cheap. A per-key Redis lock would be the fix if traffic grows.
7. **Soft delete keeps the slug reserved.** A deleted product's slug cannot be reused. This avoids old links suddenly showing a different product.
