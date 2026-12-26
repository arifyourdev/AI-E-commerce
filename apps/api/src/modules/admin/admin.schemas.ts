import { z } from "zod";

const queryInt = (min: number, max: number) =>
  z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(min).max(max).optional());

const ROLES = ["CUSTOMER", "ADMIN"] as const;

export const topProductsSchema = {
  query: z.object({
    /** Look-back window in days. Fixed choices keep the number of cache keys small. */
    days: z
      .enum(["7", "30", "90"])
      .optional()
      .transform((v) => Number(v ?? "30")),
    limit: queryInt(1, 50).transform((v) => v ?? 10),
  }),
};

export const listUsersSchema = {
  query: z.object({
    /** Part of an email address or name, case-insensitive. */
    q: z.string().trim().min(1).max(100).optional(),
    role: z.enum(ROLES).optional(),
    page: queryInt(1, 1000).transform((v) => v ?? 1),
    limit: queryInt(1, 100).transform((v) => v ?? 50),
  }),
};

export const changeRoleSchema = {
  params: z.object({ id: z.uuid({ error: "Must be a valid ID." }) }),
  body: z.strictObject({ role: z.enum(ROLES) }),
};
