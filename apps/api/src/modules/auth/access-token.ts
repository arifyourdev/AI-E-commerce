import { createHash, createPrivateKey, createPublicKey, randomUUID, sign, verify, type KeyObject } from "node:crypto";
import { errors, jwtVerify, SignJWT } from "jose";
import type { Clock } from "../../common/time/clock.js";
import type { Role } from "../users/index.js";
import { InvalidTokenError, TokenExpiredError } from "./auth.errors.js";
import type { AuthUser } from "./auth.types.js";

const ALGORITHM = "RS256";
const MIN_RSA_BITS = 2048;
const ROLES: readonly Role[] = ["CUSTOMER", "ADMIN"];

export type JwtKeys = { privateKey: KeyObject; publicKey: KeyObject; keyId: string };

export class JwtKeyError extends Error {
  override name = "JwtKeyError";
}

/**
 * Loads and checks the RS256 key pair from base64-encoded PEM.
 * Fails at startup (not on the first login) if the keys are malformed, not
 * RSA, shorter than 2048 bits, or do not belong together.
 */
export function loadJwtKeys(privateKeyBase64: string, publicKeyBase64: string): JwtKeys {
  let privateKey: KeyObject;
  let publicKey: KeyObject;
  try {
    privateKey = createPrivateKey(Buffer.from(privateKeyBase64, "base64").toString("utf8"));
    publicKey = createPublicKey(Buffer.from(publicKeyBase64, "base64").toString("utf8"));
  } catch (err) {
    throw new JwtKeyError("JWT keys are not valid base64-encoded PEM keys.", { cause: err });
  }
  for (const key of [privateKey, publicKey]) {
    if (key.asymmetricKeyType !== "rsa") throw new JwtKeyError("JWT keys must be RSA keys (RS256).");
    const bits = key.asymmetricKeyDetails?.modulusLength ?? 0;
    if (bits < MIN_RSA_BITS) throw new JwtKeyError(`JWT keys must be at least ${MIN_RSA_BITS} bits (got ${bits}).`);
  }
  const probe = Buffer.from("key-pair-check");
  if (!verify("sha256", probe, publicKey, sign("sha256", probe, privateKey))) {
    throw new JwtKeyError("JWT_PUBLIC_KEY_BASE64 does not match JWT_PRIVATE_KEY_BASE64.");
  }
  // Key ID = short fingerprint of the public key; lets verifiers pick the
  // right key during a future key rotation.
  const keyId = createPublicKeyFingerprint(publicKey);
  return { privateKey, publicKey, keyId };
}

function createPublicKeyFingerprint(publicKey: KeyObject): string {
  const der = publicKey.export({ type: "spki", format: "der" });
  return createHash("sha256").update(der).digest("base64url").slice(0, 16);
}

export type AccessTokenOptions = {
  issuer: string;
  audience: string;
  ttlSeconds: number;
};

/**
 * Issues and verifies short-lived access tokens (JWT, RS256).
 *
 * Claims: sub (user ID), role, iss, aud, iat, exp, jti.
 * Verification pins the algorithm to RS256, so tokens signed with "none" or
 * with HS256 using the public key as a secret ("algorithm confusion") are
 * rejected. The Python chat service verifies with the same public key.
 */
export class AccessTokenService {
  constructor(
    private readonly keys: JwtKeys,
    private readonly options: AccessTokenOptions,
    private readonly clock: Clock,
  ) {}

  get ttlSeconds(): number {
    return this.options.ttlSeconds;
  }

  async sign(user: AuthUser): Promise<string> {
    const nowSeconds = Math.floor(this.clock.now().getTime() / 1000);
    return new SignJWT({ role: user.role })
      .setProtectedHeader({ alg: ALGORITHM, kid: this.keys.keyId, typ: "JWT" })
      .setSubject(user.id)
      .setIssuer(this.options.issuer)
      .setAudience(this.options.audience)
      .setIssuedAt(nowSeconds)
      .setExpirationTime(nowSeconds + this.options.ttlSeconds)
      .setJti(randomUUID())
      .sign(this.keys.privateKey);
  }

  /** Returns the caller, or throws TokenExpiredError / InvalidTokenError. */
  async verify(token: string): Promise<AuthUser> {
    try {
      const { payload } = await jwtVerify(token, this.keys.publicKey, {
        algorithms: [ALGORITHM],
        issuer: this.options.issuer,
        audience: this.options.audience,
        currentDate: this.clock.now(),
        requiredClaims: ["sub", "exp", "iat"],
      });
      const role = payload.role;
      if (typeof payload.sub !== "string" || !ROLES.includes(role as Role)) throw new InvalidTokenError();
      return { id: payload.sub, role: role as Role };
    } catch (err) {
      if (err instanceof errors.JWTExpired) throw new TokenExpiredError();
      throw new InvalidTokenError();
    }
  }
}
