import bcrypt from "bcrypt";

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(password: string, hash: string): Promise<boolean>;
  /** Runs a full-cost comparison against a fixed hash and discards the result. See BcryptPasswordHasher. */
  verifyDummy(password: string): Promise<void>;
  /** True if `hash` was made with a lower cost than the current setting (re-hash on next login). */
  needsRehash(hash: string): boolean;
}

/**
 * bcrypt with a configurable cost (default 12).
 *
 * bcrypt only uses the first 72 BYTES of a password; the request schema
 * rejects longer passwords, so two different long passwords can never be
 * treated as equal.
 */
export class BcryptPasswordHasher implements PasswordHasher {
  private dummyHash: Promise<string> | undefined;

  constructor(private readonly cost: number) {}

  hash(password: string): Promise<string> {
    return bcrypt.hash(password, this.cost);
  }

  verify(password: string, hash: string): Promise<boolean> {
    return bcrypt.compare(password, hash);
  }

  /**
   * Used when the email does not exist (or the account is locked), so that
   * those responses take as long as a real password check. Without this an
   * attacker could find registered emails by timing the response.
   */
  async verifyDummy(password: string): Promise<void> {
    this.dummyHash ??= bcrypt.hash("dummy-password-for-timing", this.cost);
    await bcrypt.compare(password, await this.dummyHash);
  }

  needsRehash(hash: string): boolean {
    return bcrypt.getRounds(hash) < this.cost;
  }
}
