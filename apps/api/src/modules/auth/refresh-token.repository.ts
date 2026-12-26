import type { Db } from "../../common/db/prisma.js";

export type RefreshTokenRecord = {
  id: string;
  userId: string;
  familyId: string;
  expiresAt: Date;
  revokedAt: Date | null;
  replacedById: string | null;
};

export interface RefreshTokenRepository {
  create(
    data: { userId: string; familyId: string; tokenHash: string; expiresAt: Date; userAgent?: string; ip?: string },
    db?: Db,
  ): Promise<RefreshTokenRecord>;
  findByHash(tokenHash: string, db?: Db): Promise<RefreshTokenRecord | null>;
  /**
   * Revokes the token only if it is still active. Returns true if THIS call
   * revoked it. Two concurrent refreshes with the same token: exactly one wins.
   */
  revokeIfActive(id: string, now: Date, db?: Db): Promise<boolean>;
  setReplacedBy(id: string, replacedById: string, db?: Db): Promise<void>;
  revokeFamily(familyId: string, now: Date, db?: Db): Promise<number>;
  revokeAllForUser(userId: string, now: Date, db?: Db): Promise<number>;
  /** Deletes tokens that expired before `cutoff`, in batches. Returns rows deleted. */
  deleteExpired(cutoff: Date, batchSize: number, db?: Db): Promise<number>;
}

const select = {
  id: true,
  userId: true,
  familyId: true,
  expiresAt: true,
  revokedAt: true,
  replacedById: true,
} as const;

export class PrismaRefreshTokenRepository implements RefreshTokenRepository {
  constructor(private readonly prisma: Db) {}

  create(
    data: { userId: string; familyId: string; tokenHash: string; expiresAt: Date; userAgent?: string; ip?: string },
    db: Db = this.prisma,
  ): Promise<RefreshTokenRecord> {
    return db.refreshToken.create({
      data: {
        ...data,
        userAgent: data.userAgent?.slice(0, 255),
        ip: data.ip?.slice(0, 45),
      },
      select,
    });
  }

  findByHash(tokenHash: string, db: Db = this.prisma): Promise<RefreshTokenRecord | null> {
    return db.refreshToken.findUnique({ where: { tokenHash }, select });
  }

  async revokeIfActive(id: string, now: Date, db: Db = this.prisma): Promise<boolean> {
    const { count } = await db.refreshToken.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: now } });
    return count === 1;
  }

  async setReplacedBy(id: string, replacedById: string, db: Db = this.prisma): Promise<void> {
    await db.refreshToken.update({ where: { id }, data: { replacedById } });
  }

  async revokeFamily(familyId: string, now: Date, db: Db = this.prisma): Promise<number> {
    const { count } = await db.refreshToken.updateMany({ where: { familyId, revokedAt: null }, data: { revokedAt: now } });
    return count;
  }

  async revokeAllForUser(userId: string, now: Date, db: Db = this.prisma): Promise<number> {
    const { count } = await db.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } });
    return count;
  }

  async deleteExpired(cutoff: Date, batchSize: number, db: Db = this.prisma): Promise<number> {
    return db.$executeRaw`
      DELETE FROM refresh_tokens
      WHERE id IN (
        SELECT id FROM refresh_tokens
        WHERE expires_at < ${cutoff}
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED
      )`;
  }
}
