import type { Express } from "express";
import path from "node:path";
import { createApp } from "./app.js";
import { RedisCache, type CachePort } from "./common/cache/cache.js";
import { createRedis, waitForRedis, type Redis } from "./common/cache/redis.js";
import { createPrisma, createTransactionRunner, type PrismaClient } from "./common/db/prisma.js";
import type { Job } from "./common/jobs/job-runner.js";
import { createLogger, type Logger } from "./common/logger.js";
import { createRateLimiter } from "./common/middleware/index.js";
import { systemClock, type Clock } from "./common/time/clock.js";
import type { Env } from "./config/env.js";
import { IdempotencyStore } from "./common/idempotency/idempotency.js";
import { cleanupGuestCartsJob } from "./jobs/cleanup-guest-carts.job.js";
import { cleanupIdempotencyKeysJob } from "./jobs/cleanup-idempotency-keys.job.js";
import { cleanupRefreshTokensJob } from "./jobs/cleanup-refresh-tokens.job.js";
import { expireReservationsJob } from "./jobs/expire-reservations.job.js";
import {
  AdminController,
  createAdminRouter,
  DashboardService,
  PrismaAuditRepository,
  PrismaDashboardRepository,
  UsersAdminService,
} from "./modules/admin/index.js";
import {
  AccessTokenService,
  AuthController,
  AuthService,
  BcryptPasswordHasher,
  createAuthRouter,
  loadJwtKeys,
  PrismaRefreshTokenRepository,
} from "./modules/auth/index.js";
import { CartController, CartService, createCartRouter, PrismaCartRepository } from "./modules/cart/index.js";
import {
  CatalogAdminController,
  CatalogAdminService,
  CatalogCache,
  CatalogController,
  CatalogService,
  createCatalogAdminRouter,
  createCatalogRouter,
  PrismaCategoryRepository,
  PrismaProductRepository,
} from "./modules/catalog/index.js";
import {
  createInventoryAdminRouter,
  InventoryAdminController,
  InventoryAdminService,
  InventoryService,
  PrismaInventoryRepository,
} from "./modules/inventory/index.js";
import {
  CheckoutService,
  createOrderAdminRouter,
  createOrderRouter,
  OrderAdminController,
  OrderAdminService,
  OrderController,
  OrderLifecycle,
  OrderService,
  PrismaOrderRepository,
} from "./modules/orders/index.js";
import { createUploadsRouter, ImageStore } from "./modules/uploads/index.js";
import { PrismaUserRepository } from "./modules/users/index.js";

/**
 * Composition root: the ONE place where concrete classes are created and
 * wired together (manual dependency injection, architecture §4).
 * Everything else receives its dependencies through parameters.
 */
export type Container = {
  env: Env;
  logger: Logger;
  clock: Clock;
  prisma: PrismaClient;
  redis: Redis;
  cache: CachePort;
  accessTokens: AccessTokenService;
  /** Stock API for the cart and orders modules (and their tests). */
  inventory: InventoryService;
  /** Order status changes (payments in Module 6, and tests). */
  orderLifecycle: OrderLifecycle;
  jobs: Job[];
  /**
   * Call once before serving: checks the database (required) and waits up to
   * 3 s for Redis (optional; a warning is logged if it is not reachable).
   */
  connect: () => Promise<void>;
  /**
   * Builds the HTTP application. Called by the API process only (the worker
   * does not serve HTTP), AFTER connect(), so Redis-backed rate limiters
   * start with a live connection.
   */
  createHttpApp: () => Express;
  /** Closes database and Redis connections. */
  dispose: () => Promise<void>;
};

export type ContainerOverrides = {
  /** Tests pass a FakeClock to control token expiry and lockouts. */
  clock?: Clock;
};

export function buildContainer(env: Env, logger: Logger = createLogger(env), overrides: ContainerOverrides = {}): Container {
  const clock = overrides.clock ?? systemClock;
  const prisma = createPrisma(env.DATABASE_URL);
  const transaction = createTransactionRunner(prisma);
  const redis = createRedis(env.REDIS_URL, logger);
  const cache = new RedisCache(redis, logger);

  // --- Users and authentication (module 1) ---
  const users = new PrismaUserRepository(prisma);
  const refreshTokens = new PrismaRefreshTokenRepository(prisma);
  const accessTokens = new AccessTokenService(
    loadJwtKeys(env.JWT_PRIVATE_KEY_BASE64, env.JWT_PUBLIC_KEY_BASE64),
    { issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE, ttlSeconds: env.ACCESS_TOKEN_TTL_SECONDS },
    clock,
  );
  const authService = new AuthService(
    { users, refreshTokens, hasher: new BcryptPasswordHasher(env.BCRYPT_COST), accessTokens, transaction, clock, logger },
    {
      refreshTokenTtlDays: env.REFRESH_TOKEN_TTL_DAYS,
      lockoutThreshold: env.LOGIN_LOCKOUT_THRESHOLD,
      lockoutMinutes: env.LOGIN_LOCKOUT_MINUTES,
    },
  );

  // --- Catalog (module 2) ---
  const categories = new PrismaCategoryRepository(prisma);
  const products = new PrismaProductRepository(prisma);
  const catalogCache = new CatalogCache(cache, logger);
  const catalogService = new CatalogService({ categories, products, cache: catalogCache });
  const catalogAdminService = new CatalogAdminService({
    categories,
    products,
    cache: catalogCache,
    transaction,
    clock,
    logger,
  });

  // --- Inventory (module 3) ---
  const inventoryRepository = new PrismaInventoryRepository(prisma);
  const inventory = new InventoryService({ inventory: inventoryRepository, logger });
  const inventoryAdminService = new InventoryAdminService({
    inventory: inventoryRepository,
    transaction,
    catalogCache,
    logger,
  });

  // --- Cart (module 4) ---
  const carts = new PrismaCartRepository(prisma);
  const cartService = new CartService({ carts, stock: inventory, transaction, logger });

  // --- Orders (module 5) ---
  const orders = new PrismaOrderRepository(prisma);
  const orderLifecycle = new OrderLifecycle({ orders, stock: inventory, transaction, clock, logger });
  const checkoutService = new CheckoutService(
    {
      orders,
      cart: cartService,
      stock: inventory,
      users,
      idempotency: new IdempotencyStore(prisma, clock),
      transaction,
      clock,
      logger,
    },
    {
      reservationMinutes: env.ORDER_RESERVATION_MINUTES,
      shippingFlatCents: env.SHIPPING_FLAT_CENTS,
      taxRateBps: env.TAX_RATE_BPS,
      currency: "USD",
    },
  );
  const orderService = new OrderService(orders, orderLifecycle);
  const orderAdminService = new OrderAdminService(orders, orderLifecycle);

  // --- Admin dashboard and user management (module 7) ---
  const dashboardService = new DashboardService({
    dashboard: new PrismaDashboardRepository(prisma),
    lowStock: inventoryAdminService,
    cache,
    clock,
    timezone: env.STORE_TIMEZONE,
  });
  const usersAdminService = new UsersAdminService({
    users,
    sessions: refreshTokens,
    audit: new PrismaAuditRepository(),
    transaction,
    clock,
    logger,
  });

  /** Product images on local disk, served at /uploads (nginx and the dev servers proxy it to the API). */
  const uploadsDir = path.resolve(env.UPLOADS_DIR);
  const imageStore = new ImageStore(uploadsDir, "/uploads");

  const jobs: Job[] = [
    cleanupIdempotencyKeysJob(prisma, logger),
    cleanupRefreshTokensJob(refreshTokens, clock, logger),
    cleanupGuestCartsJob(carts, clock, logger),
    expireReservationsJob(orders, orderLifecycle, clock, logger),
  ];

  return {
    env,
    logger,
    clock,
    prisma,
    redis,
    cache,
    accessTokens,
    inventory,
    orderLifecycle,
    jobs,
    connect: async () => {
      await imageStore.init();
      await prisma.$queryRaw`SELECT 1`; // fail fast if the database is unreachable
      if (!(await waitForRedis(redis, 3_000))) {
        logger.warn("redis not reachable at startup; continuing without cache (fail-open rate limits allow traffic, fail-closed ones reject it)");
      }
    },
    createHttpApp: () => {
      const rateLimiterDeps = { redis, logger };
      return createApp({
        logger,
        trustProxy: env.TRUST_PROXY,
        globalRateLimiter: createRateLimiter(
          {
            name: "global",
            windowMs: env.RATE_LIMIT_GLOBAL_WINDOW_MS,
            limit: env.RATE_LIMIT_GLOBAL_MAX,
            failClosed: false,
          },
          rateLimiterDeps,
        ),
        staticDirs: [{ path: "/uploads", dir: uploadsDir }],
        rawRouters: [
          {
            path: "/api/v1/admin/uploads",
            router: createUploadsRouter({
              store: imageStore,
              accessTokens,
              rateLimiterDeps,
              maxBytes: env.UPLOAD_MAX_BYTES,
              limits: { max: env.RATE_LIMIT_UPLOAD_MAX, windowMs: env.RATE_LIMIT_UPLOAD_WINDOW_MS },
            }),
          },
        ],
        health: {
          checkDatabase: async () => {
            await prisma.$queryRaw`SELECT 1`;
          },
          checkRedis: async () => {
            await redis.ping();
          },
        },
        apiRouters: [
          {
            path: "/",
            router: createAuthRouter({
              controller: new AuthController(authService, { cookieSecure: env.COOKIE_SECURE }),
              accessTokens,
              appOrigin: env.APP_ORIGIN,
              extraOrigins: env.ADMIN_DEV_ORIGINS,
              rateLimiterDeps,
              limits: {
                loginIpMax: env.RATE_LIMIT_LOGIN_IP_MAX,
                loginEmailMax: env.RATE_LIMIT_LOGIN_EMAIL_MAX,
                loginWindowMs: env.RATE_LIMIT_LOGIN_WINDOW_MS,
                registerMax: env.RATE_LIMIT_REGISTER_MAX,
                registerWindowMs: env.RATE_LIMIT_REGISTER_WINDOW_MS,
              },
            }),
          },
          {
            path: "/",
            router: createCartRouter({
              controller: new CartController(cartService, { cookieSecure: env.COOKIE_SECURE }),
              accessTokens,
              appOrigin: env.APP_ORIGIN,
              rateLimiterDeps,
              limits: { writeMax: env.RATE_LIMIT_CART_MAX, writeWindowMs: env.RATE_LIMIT_CART_WINDOW_MS },
            }),
          },
          {
            path: "/",
            router: createOrderRouter({
              controller: new OrderController(checkoutService, orderService, { cookieSecure: env.COOKIE_SECURE }),
              accessTokens,
              appOrigin: env.APP_ORIGIN,
              rateLimiterDeps,
              limits: {
                checkoutMax: env.RATE_LIMIT_CHECKOUT_MAX,
                checkoutIpMax: env.RATE_LIMIT_CHECKOUT_IP_MAX,
                checkoutWindowMs: env.RATE_LIMIT_CHECKOUT_WINDOW_MS,
                lookupMax: env.RATE_LIMIT_ORDER_LOOKUP_MAX,
                lookupWindowMs: env.RATE_LIMIT_ORDER_LOOKUP_WINDOW_MS,
              },
            }),
          },
          {
            path: "/admin/orders",
            router: createOrderAdminRouter(new OrderAdminController(orderAdminService), accessTokens),
          },
          { path: "/admin", router: createAdminRouter(new AdminController(dashboardService, usersAdminService), accessTokens) },
          // Before the /admin catalog router, so its requests are authenticated only once.
          {
            path: "/admin/inventory",
            router: createInventoryAdminRouter(new InventoryAdminController(inventoryAdminService), accessTokens),
          },
          { path: "/", router: createCatalogRouter(new CatalogController(catalogService)) },
          {
            path: "/admin",
            router: createCatalogAdminRouter(new CatalogAdminController(catalogAdminService), accessTokens),
          },
        ],
      });
    },
    dispose: async () => {
      await Promise.allSettled([prisma.$disconnect(), redis.quit()]);
    },
  };
}
