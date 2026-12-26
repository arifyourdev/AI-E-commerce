import type { Db, Prisma } from "../../common/db/prisma.js";

export type AuditEntry = {
  actorUserId: string;
  /** e.g. "user.role_change" */
  action: string;
  entityType: string;
  entityId: string;
  before?: Prisma.InputJsonValue;
  after?: Prisma.InputJsonValue;
  ip?: string | null;
};

/** Append-only admin audit trail (audit_log). Written in the same transaction as the change it records. */
export interface AuditRepository {
  record(entry: AuditEntry, tx: Db): Promise<void>;
}

export class PrismaAuditRepository implements AuditRepository {
  async record(entry: AuditEntry, tx: Db): Promise<void> {
    await tx.auditLog.create({ data: { ...entry, ip: entry.ip ?? null } });
  }
}
