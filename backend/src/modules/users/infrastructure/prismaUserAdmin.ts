import type { PrismaClient } from '../../../generated/prisma/client.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import type { DbClient } from '../../../shared/infrastructure/database/prisma.js';
import { AuditAction } from '../../audit/domain/auditActions.js';
import { recordAuditEvent } from '../../audit/infrastructure/auditRepository.js';
import type { AuthUser } from '../../auth/application/ports.js';
import {
  UserAdminError,
  type ChangeRoleInput,
  type ChangeStatusInput,
  type Page,
  type UserAdminService,
  type UserListQuery,
} from '../application/userAdmin.js';
import { toAuthUser } from './prismaUserDirectory.js';

/**
 * Called inside the role-change transaction. Phase 2 plugs in the revocation of the user's
 * open access entitlements and delegated Course Creator permissions when they leave the
 * TEACHER / COURSE_CREATOR role, so a later re-grant of the role never silently restores old
 * access. Deactivation does NOT revoke anything: it is reversible, and every policy already
 * denies an inactive account.
 */
export type AccessLossHandler = (
  tx: Prisma.TransactionClient,
  input: {
    userId: string;
    /** Acting administrator; null for the trusted development CLI. */
    actorId: string | null;
    kind: 'ROLE_CHANGED';
    fromRole: string;
    toRole: string;
    reason: string;
    requestId?: string | undefined;
    ip?: string | undefined;
  },
) => Promise<void>;

/**
 * Locks every active ADMIN row (in a fixed order, so concurrent changes cannot deadlock)
 * and returns their ids. Two simultaneous demotions or deactivations are serialised: the
 * second re-reads the rows after the first commits and sees one admin fewer. A plain COUNT
 * under READ COMMITTED let both succeed and left no administrator (Sprint 1 finding #3).
 */
export async function lockActiveAdmins(db: DbClient): Promise<string[]> {
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    SELECT u.id FROM "user" u
    JOIN "role" r ON r.id = u.role_id
    WHERE r.name = 'ADMIN' AND u.is_active
    ORDER BY u.id
    FOR UPDATE OF u`;
  return rows.map((r) => r.id);
}

export class PrismaUserAdmin implements UserAdminService {
  constructor(
    private readonly prisma: () => PrismaClient,
    private readonly onAccessLost: AccessLossHandler = async () => undefined,
  ) {}

  async list(query: UserListQuery): Promise<Page<AuthUser>> {
    const where: Prisma.UserWhereInput = {
      ...(query.role ? { role: { name: query.role } } : {}),
      ...(query.status ? { isActive: query.status === 'active' } : {}),
      ...(query.q
        ? {
            OR: [
              { email: { contains: query.q, mode: 'insensitive' } },
              { fullName: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
      ...(query.cursor ? { id: { gt: query.cursor } } : {}),
    };
    // UUID v7 ids are time-ordered, so id order is a stable cursor.
    const rows = await this.prisma().user.findMany({
      where,
      include: { role: true },
      orderBy: { id: 'asc' },
      take: query.limit + 1,
    });
    const hasMore = rows.length > query.limit;
    const data = rows.slice(0, query.limit).map(toAuthUser);
    return {
      data,
      page: { nextCursor: hasMore ? (data.at(-1)?.id ?? null) : null, limit: query.limit },
    };
  }

  async get(userId: string): Promise<AuthUser | null> {
    const user = await this.prisma().user.findUnique({
      where: { id: userId },
      include: { role: true },
    });
    return user ? toAuthUser(user) : null;
  }

  changeRole(input: ChangeRoleInput): Promise<AuthUser> {
    if (input.actor.id === input.userId) return Promise.reject(new UserAdminError('SELF_CHANGE'));

    return this.prisma().$transaction(async (tx) => {
      // Lock order: admins first (same order as changeStatus), then the target row.
      const admins = await lockActiveAdmins(tx);
      const user = await tx.user.findUnique({
        where: { id: input.userId },
        include: { role: true },
      });
      if (!user) throw new UserAdminError('NOT_FOUND');
      const from = user.role.name;
      if (from === input.role) return toAuthUser(user);

      if (from === 'ADMIN' && user.isActive && admins.length <= 1) {
        throw new UserAdminError('LAST_ADMIN');
      }

      const updated = await tx.user.update({
        where: { id: user.id },
        data: { role: { connect: { name: input.role } } },
        include: { role: true },
      });
      await recordAuditEvent(tx, {
        action: AuditAction.UserRoleChanged,
        actorId: input.actor.id,
        targetType: 'user',
        targetId: user.id,
        reason: input.reason,
        metadata: { from, to: input.role, source: 'api' },
        requestId: input.ctx.requestId,
        ip: input.ctx.ip,
      });
      await this.onAccessLost(tx, {
        userId: user.id,
        actorId: input.actor.id,
        kind: 'ROLE_CHANGED',
        fromRole: from,
        toRole: input.role,
        reason: input.reason,
        requestId: input.ctx.requestId,
        ip: input.ctx.ip,
      });
      return toAuthUser(updated);
    });
  }

  changeStatus(input: ChangeStatusInput): Promise<AuthUser> {
    if (input.actor.id === input.userId && !input.isActive) {
      return Promise.reject(new UserAdminError('SELF_DEACTIVATION'));
    }

    return this.prisma().$transaction(async (tx) => {
      const admins = await lockActiveAdmins(tx);
      const user = await tx.user.findUnique({
        where: { id: input.userId },
        include: { role: true },
      });
      if (!user) throw new UserAdminError('NOT_FOUND');
      if (user.isActive === input.isActive) return toAuthUser(user);

      if (
        !input.isActive &&
        user.role.name === 'ADMIN' &&
        admins.includes(user.id) &&
        admins.length <= 1
      ) {
        throw new UserAdminError('LAST_ADMIN_DEACTIVATION');
      }

      const updated = await tx.user.update({
        where: { id: user.id },
        data: { isActive: input.isActive },
        include: { role: true },
      });
      await recordAuditEvent(tx, {
        action: input.isActive ? AuditAction.UserActivated : AuditAction.UserDeactivated,
        actorId: input.actor.id,
        targetType: 'user',
        targetId: user.id,
        reason: input.reason,
        metadata: { from: user.isActive, to: input.isActive, role: user.role.name, source: 'api' },
        requestId: input.ctx.requestId,
        ip: input.ctx.ip,
      });
      return toAuthUser(updated);
    });
  }
}
