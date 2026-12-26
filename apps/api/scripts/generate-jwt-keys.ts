/**
 * Generates a new RS256 key pair for access tokens and prints the two
 * environment lines to add to .env (or to your secret store).
 *
 *   npm run keys:generate
 *
 * The private key signs tokens and must stay secret (API only).
 * The public key verifies tokens; the Python chat service needs it too.
 */
import { generateKeyPairSync } from "node:crypto";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 3072,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

const b64 = (pem: string) => Buffer.from(pem, "utf8").toString("base64");

process.stdout.write(`JWT_PRIVATE_KEY_BASE64=${b64(privateKey)}\nJWT_PUBLIC_KEY_BASE64=${b64(publicKey)}\n`);
