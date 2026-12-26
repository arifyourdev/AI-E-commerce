import { createHash } from "node:crypto";
import type { CachePort } from "../../common/cache/cache.js";
import type { Logger } from "../../common/logger.js";

const GENERATION_KEY = "catalog:gen";

export const CATALOG_TTL_SECONDS = {
  categories: 3600,
  product: 300,
  list: 60,
} as const;

/**
 * Catalog cache with ONE generation number (architecture §10, refined here).
 *
 * Every key contains the current generation: catalog:g{gen}:product:{slug}.
 * Any catalog write increments the generation, so all older entries are
 * never read again and simply expire. This avoids the classic cache-aside
 * race: a reader that loaded OLD data just before a write commits stores it
 * under the OLD generation, where nobody looks any more.
 *
 * The generation starts at a time-based number (not 0). If Redis ever loses
 * the counter (flush, eviction), the new sequence cannot collide with keys
 * left over from the old one.
 *
 * Fail-open: if Redis is unavailable, reads go straight to Postgres.
 */
export class CatalogCache {
  constructor(
    private readonly cache: CachePort,
    private readonly logger: Logger,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Returns the cached value or loads, caches and returns it.
   * `null` results (e.g. unknown slug) are NOT cached, so requests for
   * random slugs cannot fill Redis.
   */
  async read<T>(name: string, ttlSeconds: number, load: () => Promise<T>): Promise<T> {
    const gen = await this.generation();
    if (gen === undefined) return load();
    const key = `catalog:g${gen}:${name}`;
    const cached = await this.cache.get<T>(key);
    if (cached !== undefined) return cached;
    const value = await load();
    if (value !== null) await this.cache.set(key, value, ttlSeconds);
    return value;
  }

  /** Call AFTER a catalog write has committed. */
  async invalidate(): Promise<void> {
    if ((await this.cache.incr(GENERATION_KEY)) === undefined) {
      this.logger.warn("catalog cache invalidation failed; cached pages may be stale until their TTL ends");
    }
  }

  /** Stable cache-key part for a query object (key order does not matter). */
  static hashQuery(query: Record<string, unknown>): string {
    const canonical = Object.entries(query)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1));
    return createHash("sha256").update(JSON.stringify(canonical)).digest("base64url").slice(0, 22);
  }

  private async generation(): Promise<number | undefined> {
    const gen = await this.cache.get<number>(GENERATION_KEY);
    if (gen !== undefined) return gen;
    await this.cache.setIfAbsent(GENERATION_KEY, this.now());
    return this.cache.get<number>(GENERATION_KEY);
  }
}
