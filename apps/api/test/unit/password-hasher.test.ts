import bcrypt from "bcrypt";
import { describe, expect, it } from "vitest";
import { BcryptPasswordHasher } from "../../src/modules/auth/index.js";

describe("BcryptPasswordHasher", () => {
  const hasher = new BcryptPasswordHasher(10);

  it("hashes with the configured cost and verifies", async () => {
    const hash = await hasher.hash("correct horse 1");
    expect(hash).toMatch(/^\$2[aby]\$10\$/);
    expect(await hasher.verify("correct horse 1", hash)).toBe(true);
    expect(await hasher.verify("wrong horse 1", hash)).toBe(false);
  });

  it("salts every hash", async () => {
    expect(await hasher.hash("same password 1")).not.toBe(await hasher.hash("same password 1"));
  });

  it("asks for a re-hash only when the stored cost is lower", async () => {
    const strong = new BcryptPasswordHasher(11);
    expect(strong.needsRehash(await bcrypt.hash("p4ssword", 10))).toBe(true);
    expect(strong.needsRehash(await bcrypt.hash("p4ssword", 11))).toBe(false);
  });

  it("verifyDummy resolves without throwing", async () => {
    await expect(hasher.verifyDummy("anything")).resolves.toBeUndefined();
  });
});
