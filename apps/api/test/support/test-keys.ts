import { generateKeyPairSync } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";

/** A fresh RS256 key pair per test process (2048-bit: fast, still accepted). */
function makeKeys() {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return {
    privatePem: privateKey,
    publicPem: publicKey,
    privateBase64: Buffer.from(privateKey).toString("base64"),
    publicBase64: Buffer.from(publicKey).toString("base64"),
  };
}

export const testKeys = makeKeys();
export const otherTestKeys = makeKeys();

export const TEST_APP_ORIGIN = "http://shop.test";

/** The variables every test environment needs besides DB and Redis URLs. */
export const baseTestEnv = {
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  APP_ORIGIN: TEST_APP_ORIGIN,
  JWT_PRIVATE_KEY_BASE64: testKeys.privateBase64,
  JWT_PUBLIC_KEY_BASE64: testKeys.publicBase64,
  // Cost 10 (the minimum allowed) keeps the test suite fast.
  BCRYPT_COST: "10",
  // Uploaded images go to a temporary folder, never the repo's uploads/.
  UPLOADS_DIR: path.join(tmpdir(), `shop-test-uploads-${process.pid}`),
} as const;
