import { generateKeyPairSync } from "node:crypto";
import { decodeProtectedHeader, SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { FakeClock } from "../../src/common/time/clock.js";
import { AccessTokenService, JwtKeyError, loadJwtKeys } from "../../src/modules/auth/index.js";
import { otherTestKeys, testKeys } from "../support/test-keys.js";

const options = { issuer: "shop-api", audience: "shop", ttlSeconds: 900 };
const user = { id: "0193f1e2-0000-7000-8000-000000000001", role: "CUSTOMER" as const };

function service(clock = new FakeClock(new Date("2026-12-18T12:00:00Z")), opts = options) {
  return new AccessTokenService(loadJwtKeys(testKeys.privateBase64, testKeys.publicBase64), opts, clock);
}

const b64url = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

describe("loadJwtKeys", () => {
  it("loads a matching pair and derives a stable key id", () => {
    const a = loadJwtKeys(testKeys.privateBase64, testKeys.publicBase64);
    const b = loadJwtKeys(testKeys.privateBase64, testKeys.publicBase64);
    expect(a.keyId).toHaveLength(16);
    expect(a.keyId).toBe(b.keyId);
  });

  it("rejects text that is not a PEM key", () => {
    expect(() => loadJwtKeys(Buffer.from("nope").toString("base64"), testKeys.publicBase64)).toThrow(JwtKeyError);
  });

  it("rejects a public key that does not belong to the private key", () => {
    expect(() => loadJwtKeys(testKeys.privateBase64, otherTestKeys.publicBase64)).toThrow(/does not match/);
  });

  it("rejects RSA keys shorter than 2048 bits", () => {
    const small = generateKeyPairSync("rsa", {
      modulusLength: 1024,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    expect(() =>
      loadJwtKeys(Buffer.from(small.privateKey).toString("base64"), Buffer.from(small.publicKey).toString("base64")),
    ).toThrow(/at least 2048 bits/);
  });

  it("rejects non-RSA keys", () => {
    const ec = generateKeyPairSync("ec", {
      namedCurve: "P-256",
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    expect(() =>
      loadJwtKeys(Buffer.from(ec.privateKey).toString("base64"), Buffer.from(ec.publicKey).toString("base64")),
    ).toThrow(/RSA/);
  });
});

describe("AccessTokenService", () => {
  it("signs a token that verifies back to the same user", async () => {
    const tokens = service();
    const token = await tokens.sign(user);
    expect(await tokens.verify(token)).toEqual(user);
  });

  it("uses RS256 with a key id and the configured claims", async () => {
    const token = await service().sign(user);
    const header = decodeProtectedHeader(token);
    expect(header).toMatchObject({ alg: "RS256", typ: "JWT" });
    expect(header.kid).toHaveLength(16);
    const payload = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString()) as Record<string, unknown>;
    expect(payload).toMatchObject({ sub: user.id, role: "CUSTOMER", iss: "shop-api", aud: "shop" });
    expect((payload.exp as number) - (payload.iat as number)).toBe(900);
    expect(typeof payload.jti).toBe("string");
  });

  it("reports TOKEN_EXPIRED once the lifetime has passed", async () => {
    const clock = new FakeClock(new Date("2026-12-18T12:00:00Z"));
    const tokens = service(clock);
    const token = await tokens.sign(user);
    clock.advance(899_000);
    await expect(tokens.verify(token)).resolves.toEqual(user);
    clock.advance(2_000);
    await expect(tokens.verify(token)).rejects.toMatchObject({ status: 401, code: "TOKEN_EXPIRED" });
  });

  it("rejects a token for another audience or issuer", async () => {
    const token = await service(undefined, { ...options, audience: "other" }).sign(user);
    await expect(service().verify(token)).rejects.toMatchObject({ code: "INVALID_TOKEN" });
    const token2 = await service(undefined, { ...options, issuer: "evil" }).sign(user);
    await expect(service().verify(token2)).rejects.toMatchObject({ code: "INVALID_TOKEN" });
  });

  it("rejects a token signed by a different key", async () => {
    const foreign = new AccessTokenService(
      loadJwtKeys(otherTestKeys.privateBase64, otherTestKeys.publicBase64),
      options,
      new FakeClock(new Date("2026-12-18T12:00:00Z")),
    );
    await expect(service().verify(await foreign.sign(user))).rejects.toMatchObject({ code: "INVALID_TOKEN" });
  });

  it("rejects a tampered payload (role raised to ADMIN)", async () => {
    const [header, , signature] = (await service().sign(user)).split(".");
    const forged = b64url({ sub: user.id, role: "ADMIN", iss: "shop-api", aud: "shop", iat: 1, exp: 9_999_999_999 });
    await expect(service().verify(`${header}.${forged}.${signature}`)).rejects.toMatchObject({ code: "INVALID_TOKEN" });
  });

  it('rejects an unsigned token (alg "none")', async () => {
    const now = Math.floor(new Date("2026-12-18T12:00:00Z").getTime() / 1000);
    const unsigned = `${b64url({ alg: "none", typ: "JWT" })}.${b64url({
      sub: user.id, role: "ADMIN", iss: "shop-api", aud: "shop", iat: now, exp: now + 900,
    })}.`;
    await expect(service().verify(unsigned)).rejects.toMatchObject({ code: "INVALID_TOKEN" });
  });

  it("rejects HS256 signed with the public key as secret (algorithm confusion)", async () => {
    const now = Math.floor(new Date("2026-12-18T12:00:00Z").getTime() / 1000);
    const confused = await new SignJWT({ role: "ADMIN" })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(user.id)
      .setIssuer("shop-api")
      .setAudience("shop")
      .setIssuedAt(now)
      .setExpirationTime(now + 900)
      .sign(new TextEncoder().encode(testKeys.publicPem));
    await expect(service().verify(confused)).rejects.toMatchObject({ code: "INVALID_TOKEN" });
  });

  it("rejects a validly signed token with an unknown role", async () => {
    const token = await service().sign({ id: user.id, role: "SUPERUSER" as never });
    await expect(service().verify(token)).rejects.toMatchObject({ code: "INVALID_TOKEN" });
  });

  it("rejects garbage", async () => {
    await expect(service().verify("not.a.jwt")).rejects.toMatchObject({ code: "INVALID_TOKEN" });
  });
});
