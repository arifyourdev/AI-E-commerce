import { z } from "zod";
import { normalizeEmail } from "../users/index.js";

/** bcrypt ignores everything after 72 bytes, so longer passwords are rejected (not silently cut). */
export const PASSWORD_MAX_BYTES = 72;

const email = z
  .string()
  .trim()
  .max(254)
  .pipe(z.email({ error: "Enter a valid email address." }))
  .transform(normalizeEmail);

const newPassword = z
  .string()
  .min(8, "Password must be at least 8 characters.")
  .refine((p) => Buffer.byteLength(p, "utf8") <= PASSWORD_MAX_BYTES, {
    error: `Password must be at most ${PASSWORD_MAX_BYTES} bytes.`,
  })
  .refine((p) => /\p{L}/u.test(p) && /\p{N}/u.test(p), {
    error: "Password must contain at least one letter and one digit.",
  });

export const registerSchema = {
  body: z.strictObject({
    email,
    password: newPassword,
    name: z.string().trim().min(1, "Name is required.").max(100),
  }),
};

export const loginSchema = {
  body: z.strictObject({
    email,
    // No strength rules on login (old passwords stay valid); only a sane size cap.
    password: z.string().min(1, "Password is required.").max(1024),
  }),
};

export type RegisterInput = z.output<typeof registerSchema.body>;
export type LoginInput = z.output<typeof loginSchema.body>;
