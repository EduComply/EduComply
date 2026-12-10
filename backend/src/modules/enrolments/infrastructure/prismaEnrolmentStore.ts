import type { Prisma, PrismaClient } from '../../../generated/prisma/client.js';
import type { DbClient } from '../../../shared/infrastructure/database/prisma.js';
import type { AuditInput, UserBrief } from '../../access/application/ports.js';
import {
  accessTxFor,
  type PrismaAccessStore,
} from '../../access/infrastructure/prismaAccessStore.js';
import type { StoredRoleName } from '../../users/domain/roles.js';
import type {
  EnrolmentRecord,
  EnrolmentStore,
  EnrolmentTx,
  NotificationRecord,
} from '../application/ports.js';

const toEnrolment = (e: EnrolmentRecord): EnrolmentRecord => ({
  id: e.id,
  learnerId: e.learnerId,
  courseId: e.courseId,
  courseVersionId: e.courseVersionId,
  assignedById: e.assignedById,
  assignedAt: e.assignedAt,
  status: e.status,
  endedAt: e.endedAt,
  createdAt: e.createdAt,
  updatedAt: e.updatedAt,
});

const toNotification = (n: NotificationRecord): NotificationRecord => ({
  id: n.id,
  userId: n.userId,
  type: n.type,
  title: n.title,
  body: n.body,
  courseId: n.courseId,
  enrolmentId: n.enrolmentId,
  createdAt: n.createdAt,
  readAt: n.readAt,
});

/**
 * PostgreSQL adapter for learner assignment and notifications. Scope filters are part of every
 * query (a learner's own enrolments, a user's own notifications, one course's enrolments);
 * row locks serialise concurrent changes and the schema's triggers are the final guarantee.
 */
function enrolmentTx(db: DbClient): EnrolmentTx {
  const access = accessTxFor(db as Prisma.TransactionClient);
  return {
    ...access,

    async listActiveEnrolments(courseId, learnerIds) {
      if (learnerIds.length === 0) return [];
      const rows = await db.enrolment.findMany({
        where: { courseId, learnerId: { in: [...learnerIds] }, endedAt: null },
      });
      return rows.map(toEnrolment);
    },
    async listCourseEnrolments(courseId, page) {
      const rows = await db.enrolment.findMany({
        where: { courseId, ...(page.cursor ? { id: { lt: page.cursor } } : {}) },
        orderBy: { id: 'desc' },
        take: page.limit,
      });
      return rows.map(toEnrolment);
    },
    async listMyCourses(learnerId, page) {
      const rows = await db.enrolment.findMany({
        where: {
          learnerId,
          status: { not: 'WITHDRAWN' },
          ...(page.cursor ? { id: { lt: page.cursor } } : {}),
        },
        include: {
          course: { select: { id: true, courseCode: true } },
          courseVersion: {
            select: {
              id: true,
              versionNumber: true,
              title: true,
              description: true,
              publishedAt: true,
            },
          },
        },
        orderBy: { id: 'desc' },
        take: page.limit,
      });
      return rows.map(({ course, courseVersion, ...e }) => ({
        enrolment: toEnrolment(e as EnrolmentRecord),
        course,
        version: courseVersion,
      }));
    },
    async listNotifications(userId, q) {
      const rows = await db.notification.findMany({
        where: {
          userId,
          ...(q.unreadOnly ? { readAt: null } : {}),
          ...(q.cursor ? { id: { lt: q.cursor } } : {}),
        },
        orderBy: { id: 'desc' },
        take: q.limit,
      });
      return rows.map(toNotification);
    },
    countUnreadNotifications(userId) {
      return db.notification.count({ where: { userId, readAt: null } });
    },
    async searchLearners(q, limit): Promise<UserBrief[]> {
      const rows = await db.user.findMany({
        where: {
          isActive: true,
          role: { name: 'LEARNER' },
          ...(q
            ? {
                OR: [
                  { email: { contains: q, mode: 'insensitive' } },
                  { fullName: { contains: q, mode: 'insensitive' } },
                ],
              }
            : {}),
        },
        include: { role: { select: { name: true } } },
        orderBy: { fullName: 'asc' },
        take: limit,
      });
      return rows.map((u) => ({
        id: u.id,
        email: u.email,
        fullName: u.fullName,
        role: u.role.name as StoredRoleName,
        isActive: u.isActive,
      }));
    },

    // ── locks ──
    async lockPublishedVersion(courseId) {
      const rows = await db.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "course_version"
        WHERE course_id = ${courseId}::uuid AND status = 'PUBLISHED'
        ORDER BY version_number DESC
        LIMIT 1
        FOR SHARE`;
      return rows[0] ? access.getVersion(courseId, rows[0].id) : null;
    },
    async lockNotification(userId, id) {
      await db.$queryRaw`
        SELECT id FROM "notification" WHERE id = ${id}::uuid AND user_id = ${userId}::uuid
        FOR UPDATE`;
      const n = await db.notification.findFirst({ where: { id, userId } });
      return n ? toNotification(n) : null;
    },

    // ── writes ──
    async insertEnrolments(rows) {
      if (rows.length === 0) return [];
      // ON CONFLICT DO NOTHING: a concurrent duplicate (enrolment_active_key) is skipped.
      const created = await db.enrolment.createManyAndReturn({
        data: rows.map((r) => ({ ...r })),
        skipDuplicates: true,
      });
      return created.map(toEnrolment);
    },
    async insertNotifications(rows) {
      if (rows.length === 0) return [];
      const created = await db.notification.createManyAndReturn({
        data: rows.map((r) => ({ ...r })),
      });
      return created.map(toNotification);
    },
    async markNotificationRead(id, readAt) {
      return toNotification(await db.notification.update({ where: { id }, data: { readAt } }));
    },
  };
}

export class PrismaEnrolmentStore implements EnrolmentStore {
  private readonly prisma: () => PrismaClient;
  private readonly access: PrismaAccessStore;

  constructor(prisma: () => PrismaClient, access: PrismaAccessStore) {
    this.prisma = prisma;
    this.access = access;
  }

  get read() {
    return enrolmentTx(this.prisma());
  }

  transaction<T>(fn: (tx: EnrolmentTx) => Promise<T>): Promise<T> {
    return this.prisma().$transaction((tx) => fn(enrolmentTx(tx)));
  }

  auditBestEffort(event: AuditInput): Promise<void> {
    return this.access.auditBestEffort(event);
  }
}
