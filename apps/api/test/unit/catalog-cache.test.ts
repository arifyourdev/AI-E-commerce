import { describe, expect, it, vi } from "vitest";
import type { CachePort } from "../../src/common/cache/cache.js";
import { CatalogCache } from "../../src/modules/catalog/catalog.cache.js";
import { silentLogger } from "../support/fakes.js";

/** In-memory CachePort; `down` simulates Redis being unreachable (fail-open behaviour). */
class MemoryCache implements CachePort {
  store = new Map<string, unknown>();
  down = false;
  async get<T>(key: string) { return this.down ? undefined : (this.store.get(key) as T | undefined); }
  async set(key: string, value: unknown) { if (!this.down) this.store.set(key, structuredClone(value)); }
  async del(...keys: string[]) { for (const k of keys) this.store.delete(k); }
  async getOrSet<T>(key: string, _ttl: number, load: () => Promise<T>) { return (await this.get<T>(key)) ?? load(); }
  async incr(key: string) {
    if (this.down) return undefined;
    const next = ((this.store.get(key) as number | undefined) ?? 0) + 1;
    this.store.set(key, next);
    return next;
  }
  async setIfAbsent(key: string, value: unknown) {
    if (this.down || this.store.has(key)) return false;
    this.store.set(key, value);
    return true;
  }
}

describe("CatalogCache", () => {
  it("starts the generation at a time-based number and caches under it", async () => {
    const mem = new MemoryCache();
    const cache = new CatalogCache(mem, silentLogger, () => 1_700_000_000_000);
    const load = vi.fn(async () => ({ name: "Mug" }));
    expect(await cache.read("product:mug", 60, load)).toEqual({ name: "Mug" });
    expect(await cache.read("product:mug", 60, load)).toEqual({ name: "Mug" });
    expect(load).toHaveBeenCalledTimes(1);
    expect(mem.store.has("catalog:g1700000000000:product:mug")).toBe(true);
  });

  it("invalidate() moves to a new generation, so every old entry is ignored", async () => {
    const cache = new CatalogCache(new MemoryCache(), silentLogger);
    let version = 1;
    const load = async () => ({ version });
    expect(await cache.read("list:x", 60, load)).toEqual({ version: 1 });
    version = 2;
    expect(await cache.read("list:x", 60, load)).toEqual({ version: 1 }); // cached
    await cache.invalidate();
    expect(await cache.read("list:x", 60, load)).toEqual({ version: 2 });
  });

  it("a load that started before an invalidation cannot poison the new generation", async () => {
    const mem = new MemoryCache();
    const cache = new CatalogCache(mem, silentLogger);
    let release!: () => void;
    const slowOldLoad = cache.read("product:mug", 60, () => new Promise((r) => (release = () => r({ price: 100 }))));
    await new Promise((r) => setImmediate(r)); // the reader has picked its generation
    await cache.invalidate(); // a write commits meanwhile
    release();
    await slowOldLoad; // stores the OLD value under the OLD generation
    expect(await cache.read("product:mug", 60, async () => ({ price: 200 }))).toEqual({ price: 200 });
  });

  it("does not cache null (unknown slugs cannot fill Redis)", async () => {
    const mem = new MemoryCache();
    const cache = new CatalogCache(mem, silentLogger);
    await cache.read("product:nope", 60, async () => null);
    expect([...mem.store.keys()].filter((k) => k.includes("product:nope"))).toEqual([]);
  });

  it("goes straight to the loader when Redis is down", async () => {
    const mem = new MemoryCache();
    mem.down = true;
    const cache = new CatalogCache(mem, silentLogger);
    const load = vi.fn(async () => "fresh");
    expect(await cache.read("categories", 60, load)).toBe("fresh");
    expect(await cache.read("categories", 60, load)).toBe("fresh");
    expect(load).toHaveBeenCalledTimes(2);
    await expect(cache.invalidate()).resolves.toBeUndefined(); // logs, does not throw
  });

  it("hashQuery ignores key order and undefined values", () => {
    expect(CatalogCache.hashQuery({ a: 1, b: "x", c: undefined })).toBe(CatalogCache.hashQuery({ b: "x", a: 1 }));
    expect(CatalogCache.hashQuery({ a: 1 })).not.toBe(CatalogCache.hashQuery({ a: 2 }));
  });
});
