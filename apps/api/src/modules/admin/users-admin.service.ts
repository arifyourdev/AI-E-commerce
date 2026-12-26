import type { Db, TransactionRunner } from "../../common/db/prisma.js";
import { ConflictError, NotFoundError } from "../../common/errors/index.js";
import type { Logger } from "../../common/logger.js";
import type { Clock } from "../../common/time/clock.js";
import type { Role, UserRepository, UserSearch, UserSummary } from "../users/index.js";
import type { AuditRepository } from "./audit.repository.js";

export type UsersAdminDeps = {
  users: Pick<UserRepository, "findById" | "search" | "lockAdmins" | "setRole">;
  /** From the auth module: ends every session of a demoted admin. */
  sessions: { revokeAllForUser(userId: string, now: Date, db?: Db): Promise<number> };
  audit: AuditRepository;
  transaction: TransactionRunner;
  clock: Clock;
  logger: Logger;
};

export type UserPage = { items: UserSummary[]; page: number; limit: number; hasMore: boolean };

/** ADM-3: the user list and role management. */
export class UsersAdminService {
  constructor(private readonly deps: UsersAdminDeps) {}

  async list(query: UserSearch): Promise<UserPage> {
    const { items, hasMore } = await this.deps.users.search(query);
    return { items, page: query.page, limit: query.limit, hasMore };
  }

  /**
   * Changes a user's role, with two safety rules:
   *  - an admin cannot change their OWN role (no accidental self-lockout);
   *  - the last admin cannot be demoted. All admin rows are locked first, so
   *    two admins demoting each other at the same moment cannot both succeed.
   * A demotion also revokes the user's refresh tokens. Their current access
   * token keeps the ADMIN claim until it expires (at most 15 minutes).
   */
  async changeRole(targetId: string, role: Role, actor: { id: string; ip?: string | undefined }): Promise<UserSummary> {
    if (targetId === actor.id) {
      throw new ConflictError("CANNOT_CHANGE_OWN_ROLE", "You cannot change your own role. Ask another admin.");
    }
    const now = this.deps.clock.now();
    const result = await this.deps.transaction(async (tx) => {
      const admins = await this.deps.users.lockAdmins(tx);
      const user = await this.deps.users.findById(targetId, tx);
      if (!user) throw new NotFoundError("User");
      if (user.role === role) return { user, changed: false, revoked: 0 };
      if (user.role === "ADMIN" && admins.length <= 1) {
        throw new ConflictError("LAST_ADMIN", "The last admin cannot be demoted. Promote another admin first.");
      }
      await this.deps.users.setRole(targetId, role, tx);
      const revoked = role === "ADMIN" ? 0 : await this.deps.sessions.revokeAllForUser(targetId, now, tx);
      await this.deps.audit.record(
        {
          actorUserId: actor.id,
          action: "user.role_change",
          entityType: "user",
          entityId: targetId,
          before: { role: user.role },
          after: { role },
          ip: actor.ip ?? null,
        },
        tx,
      );
      return { user: { ...user, role }, changed: true, revoked };
    });
    if (result.changed) {
      this.deps.logger.info(
        { event: "user.role_changed", targetId, role, actorId: actor.id, sessionsRevoked: result.revoked },
        "user role changed",
      );
    }
    const u = result.user;
    return { id: u.id, email: u.email, name: u.name, role: u.role, createdAt: u.createdAt, lockedUntil: u.lockedUntil };
  }
}
