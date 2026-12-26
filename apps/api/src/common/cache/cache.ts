import type { Redis } from "ioredis";
import type { Logger } from "../logger.js";

/**
 * The small caching interface services depend on (interface segregation:
 * services never see the Redis client). Values are JSON-serialised.
 *
 * Every method FAILS OPEN: if Redis is down or slow, reads behave as a cache
 * miss and writes are skipped. Postgres stays the source of truth, so a
 * Redis outage makes the API slower, never wrong or unavailable.
 */
export interface CachePort {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown, ttlSeconds: number): Promise<void>;
  del(...keys: string[]): Promise<void>;
  /** Returns the cached value, or runs `load`, caches its result and returns it. */
  getOrSet<T>(key: string, ttlSeconds: number, load: () => Promise<T>): Promise<T>;
  /** Atomically increments a counter (used for cache generation numbers). Returns undefined if Redis is unavailable. */
  incr(key: string): Promise<number | undefined>;
  /** Stores the value (no expiry) only if the key does not exist. Returns true if stored. */
  setIfAbsent(key: string, value: unknown): Promise<boolean>;
}

export class RedisCache implements CachePort {
  constructor(
    private readonly redis: Redis,
    private readonly logger: Logger,
    private readonly keyPrefix = "cache:",
  ) {}

  async get<T>(key: string): Promise<T | undefined> {
    try {
      const raw = await this.redis.get(this.keyPrefix + key);
      return raw === null ? undefined : (JSON.parse(raw) as T);
    } catch (err) {
      this.logger.warn({ err, key }, "cache get failed; treating as miss");
      return undefined;
    }
  }

  async set(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    if (value === undefined) return; // JSON cannot represent undefined
    try {
      await this.redis.set(this.keyPrefix + key, JSON.stringify(value), "EX", ttlSeconds);
    } catch (err) {
      this.logger.warn({ err, key }, "cache set failed; skipping");
    }
  }

  async del(...keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    try {
      await this.redis.del(...keys.map((k) => this.keyPrefix + k));
    } catch (err) {
      // A failed delete can leave a stale entry until its TTL expires; TTLs
      // are kept short for exactly this reason (architecture §10).
      this.logger.warn({ err, keys }, "cache delete failed; entries expire by TTL");
    }
  }

  async getOrSet<T>(key: string, ttlSeconds: number, load: () => Promise<T>): Promise<T> {
    const cached = await this.get<T>(key);
    if (cached !== undefined) return cached;
    const value = await load();
    await this.set(key, value, ttlSeconds);
    return value;
  }

  async incr(key: string): Promise<number | undefined> {
    try {
      return await this.redis.incr(this.keyPrefix + key);
    } catch (err) {
      this.logger.warn({ err, key }, "cache incr failed");
      return undefined;
    }
  }

  async setIfAbsent(key: string, value: unknown): Promise<boolean> {
    try {
      return (await this.redis.set(this.keyPrefix + key, JSON.stringify(value), "NX")) === "OK";
    } catch (err) {
      this.logger.warn({ err, key }, "cache setIfAbsent failed");
      return false;
    }
  }
}
