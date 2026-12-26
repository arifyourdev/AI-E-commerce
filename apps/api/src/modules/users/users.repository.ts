import type { Db } from "../../common/db/prisma.js";
import { isPrismaKnownError, PrismaErrorCode } from "../../common/db/prisma.js";
import { ConflictError } from "../../common/errors/index.js";
import type { User } from "../../generated/prisma/client.js";
import type { Role, UserRecord, UserSummary } from "./users.types.js";

export class EmailTakenError extends ConflictError {
  constructor() {
    super("EMAIL_TAKEN", "An account with this email already exists.");
  }
}

export interface UserRepository {
  findById(id: string, db?: Db): Promise<UserRecord | null>;
  /** `email` must already be normalised (lower-case). */
  findByEmail(email: string, db?: Db): Promise<UserRecord | null>;
  /** Throws EmailTakenError if the email is already registered. */
  create(data: { email: string; name: string; passwordHash: string }, db?: Db): Promise<UserRecord>;
  updatePasswordHash(id: string, passwordHash: string, db?: Db): Promise<void>;
  /**
   * Atomically counts one failed login. When the count reaches `threshold`,
   * the account is locked until `lockUntil` and the count starts again.
   * Returns the (possibly new) locked_until.
   */
  recordFailedLogin(id: string, threshold: number, lockUntil: Date, db?: Db): Promise<Date | null>;
  /** Clears the failure count and any lock. */
  recordSuccessfulLogin(id: string, db?: Db): Promise<void>;

  // --- admin (Module 7) ---
  /** Partial, case-insensitive email/name search; newest first. */
  search(query: UserSearch, db?: Db): Promise<{ items: UserSummary[]; hasMore: boolean }>;
  /**
   * Locks every ADMIN row (in ID order, so concurrent callers cannot
   * deadlock) and returns their IDs. Used to make "never remove the last
   * admin" race-free.
   */
  lockAdmins(tx: Db): Promise<string[]>;
  setRole(id: string, role: Role, tx: Db): Promise<void>;
}

export type UserSearch = { q?: string; role?: Role; page: number; limit: number };

/** "!" escapes LIKE wildcards in user input, so "a_b" matches only "a_b". */
const escapeLike = (s: string) => s.replace(/[!%_]/g, (c) => `!${c}`);

function toRecord(u: User): UserRecord {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    passwordHash: u.passwordHash,
    failedLoginCount: u.failedLoginCount,
    lockedUntil: u.lockedUntil,
    createdAt: u.createdAt,
  };
}

export class PrismaUserRepository implements UserRepository {
  constructor(private readonly prisma: Db) {}

  async findById(id: string, db: Db = this.prisma): Promise<UserRecord | null> {
    const user = await db.user.findUnique({ where: { id } });
    return user ? toRecord(user) : null;
  }

  async findByEmail(email: string, db: Db = this.prisma): Promise<UserRecord | null> {
    const user = await db.user.findUnique({ where: { email } });
    return user ? toRecord(user) : null;
  }

  async create(data: { email: string; name: string; passwordHash: string }, db: Db = this.prisma): Promise<UserRecord> {
    try {
      return toRecord(await db.user.create({ data }));
    } catch (err) {
      // The unique index is the real guard: two simultaneous registrations
      // with the same email cannot both succeed.
      if (isPrismaKnownError(err) && err.code === PrismaErrorCode.UniqueViolation) throw new EmailTakenError();
      throw err;
    }
  }

  async updatePasswordHash(id: string, passwordHash: string, db: Db = this.prisma): Promise<void> {
    await db.user.update({ where: { id }, data: { passwordHash } });
  }

  async recordFailedLogin(id: string, threshold: number, lockUntil: Date, db: Db = this.prisma): Promise<Date | null> {
    // One statement, so concurrent failures from many IPs are all counted.
    const rows = await db.$queryRaw<Array<{ locked_until: Date | null }>>`
      UPDATE users SET
        failed_login_count = CASE WHEN failed_login_count + 1 >= ${threshold} THEN 0 ELSE failed_login_count + 1 END,
        locked_until       = CASE WHEN failed_login_count + 1 >= ${threshold} THEN ${lockUntil} ELSE locked_until END,
        updated_at         = now()
      WHERE id = ${id}::uuid
      RETURNING locked_until`;
    return rows[0]?.locked_until ?? null;
  }

  async recordSuccessfulLogin(id: string, db: Db = this.prisma): Promise<void> {
    await db.user.updateMany({
      where: { id, OR: [{ failedLoginCount: { gt: 0 } }, { lockedUntil: { not: null } }] },
      data: { failedLoginCount: 0, lockedUntil: null },
    });
  }

  async search(query: UserSearch, db: Db = this.prisma) {
    const pattern = query.q ? `%${escapeLike(query.q.toLowerCase())}%` : null;
    const rows = await db.$queryRaw<
      Array<{ id: string; email: string; name: string; role: Role; created_at: Date; locked_until: Date | null }>
    >`
      SELECT id, email, name, role, created_at, locked_until
        FROM users
       WHERE (${pattern}::text IS NULL OR email LIKE ${pattern} ESCAPE '!' OR lower(name) LIKE ${pattern} ESCAPE '!')
         AND (${query.role ?? null}::text IS NULL OR role::text = ${query.role ?? null})
       ORDER BY created_at DESC, id DESC
       LIMIT ${query.limit + 1} OFFSET ${(query.page - 1) * query.limit}`;
    return {
      items: rows.slice(0, query.limit).map((r) => ({
        id: r.id,
        email: r.email,
        name: r.name,
        role: r.role,
        createdAt: r.created_at,
        lockedUntil: r.locked_until,
      })),
      hasMore: rows.length > query.limit,
    };
  }

  async lockAdmins(tx: Db): Promise<string[]> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM users WHERE role = 'ADMIN' ORDER BY id FOR UPDATE`;
    return rows.map((r) => r.id);
  }

  async setRole(id: string, role: Role, tx: Db): Promise<void> {
    await tx.user.update({ where: { id }, data: { role } });
  }
}
