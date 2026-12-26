import { createHash, randomBytes } from "node:crypto";

/**
 * A new opaque secret: 32 random bytes (256 bits), base64url-encoded.
 * Used for refresh tokens, guest cart tokens and guest order secrets.
 */
export function generateOpaqueToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * SHA-256 (hex) of a secret. Only this hash is stored, so a database leak
 * does not reveal usable tokens. A plain (unsalted) hash is enough here
 * because the input is 256 bits of randomness, not a guessable password.
 */
export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
