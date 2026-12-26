export type Role = "CUSTOMER" | "ADMIN";

/** A user as the application sees it (never leaves the server with the hash). */
export type UserRecord = {
  id: string;
  email: string;
  name: string;
  role: Role;
  passwordHash: string;
  failedLoginCount: number;
  lockedUntil: Date | null;
  createdAt: Date;
};

/** The user as returned by the API. */
export type PublicUser = {
  id: string;
  email: string;
  name: string;
  role: Role;
  createdAt: string;
};

export function toPublicUser(user: Pick<UserRecord, "id" | "email" | "name" | "role" | "createdAt">): PublicUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    createdAt: user.createdAt.toISOString(),
  };
}

/** Lower-case and trim, so "Alice@Example.com " and "alice@example.com" are the same account. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** A row of the admin user list (no password hash, no login counters). */
export type UserSummary = {
  id: string;
  email: string;
  name: string;
  role: Role;
  createdAt: Date;
  /** Set while the account is locked after failed logins. */
  lockedUntil: Date | null;
};
