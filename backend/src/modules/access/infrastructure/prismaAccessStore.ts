import type { Prisma, PrismaClient } from '../../../generated/prisma/client.js';
import type { DbClient } from '../../../shared/infrastructure/database/prisma.js';
import { recordAuditEvent } from '../../audit/infrastructure/auditRepository.js';
import type { StoredRoleName } from '../../users/domain/roles.js';
import type { EntitlementRecord } from '../domain/entitlements.js';
import type {
  AccessStore,
  AccessTx,
  AssessmentConfigRecord,
  AuditInput,
  CourseRecord,
  PermissionRecord,
  UserBrief,
} from '../application/ports.js';
import { logger } from '../../../shared/logger.js';

type UserRow = {
  id: string;
  email: string;
  fullName: string;
  isActive: boolean;
  role: { name: string };
};

const toUser = (u: UserRow): UserBrief => ({
  id: u.id,
  email: u.email,
  fullName: u.fullName,
  role: u.role.name as StoredRoleName,
  isActive: u.isActive,
});

const toEntitlement = (e: EntitlementRecord): EntitlementRecord => ({
  id: e.id,
  userId: e.userId,
  status: e.status,
  source: e.source,
  canCreateCourse: e.canCreateCourse,
  canPublishCourse: e.canPublishCourse,
  validFrom: e.validFrom,
  expiresAt: e.expiresAt,
  grantedAt: e.grantedAt,
  grantedById: e.grantedById,
  grantReason: e.grantReason,
  activatedAt: e.activatedAt,
  activatedById: e.activatedById,
  revokedAt: e.revokedAt,
  revokedById: e.revokedById,
  revocationReason: e.revocationReason,
});

const toCourse = (c: CourseRecord): CourseRecord => ({
  id: c.id,
  ownerId: c.ownerId,
  createdById: c.createdById,
  courseCode: c.courseCode,
  title: c.title,
  description: c.description,
  status: c.status,
  archivedAt: c.archivedAt,
  createdAt: c.createdAt,
  updatedAt: c.updatedAt,
});

type PermissionRow = Omit<PermissionRecord, 'moduleIds'> & { modules: Array<{ moduleId: string }> };

const toPermission = (p: PermissionRow): PermissionRecord => ({
  id: p.id,
  courseId: p.courseId,
  creatorId: p.creatorId,
  grantedById: p.grantedById,
  canView: p.canView,
  canEditVideos: p.canEditVideos,
  canEditQuizzes: p.canEditQuizzes,
  canSubmit: p.canSubmit,
  scopeType: p.scopeType,
  courseVersionId: p.courseVersionId,
  moduleIds: p.modules.map((m) => m.moduleId),
  grantedAt: p.grantedAt,
  revokedAt: p.revokedAt,
  revokedById: p.revokedById,
  revocationReason: p.revocationReason,
  supersedesId: p.supersedesId,
});

type AssessmentRow = Omit<AssessmentConfigRecord, 'rules'> & {
  rules: Array<
    Pick<AssessmentConfigRecord['rules'][number], 'topic' | 'difficulty' | 'questionCount'>
  >;
};

const toAssessment = (a: AssessmentRow): AssessmentConfigRecord => ({
  id: a.id,
  courseVersionId: a.courseVersionId,
  passMarkPercent: a.passMarkPercent,
  maxAttempts: a.maxAttempts,
  questionCount: a.questionCount,
  selectionMode: a.selectionMode,
  questionBankId: a.questionBankId,
  rules: a.rules.map((r) => ({
    topic: r.topic,
    difficulty: r.difficulty,
    questionCount: r.questionCount,
  })),
  updatedById: a.updatedById,
  createdAt: a.createdAt,
  updatedAt: a.updatedAt,
});

const withRules = { rules: { orderBy: { sequenceOrder: 'asc' } } } as const;

const withRole = { role: { select: { name: true } } } as const;
const withModules = { modules: { select: { moduleId: true } } } as const;

/**
 * PostgreSQL adapter for the access and course use cases. Scope filters are applied in the
 * queries (e.g. owned courses, a creator's own grants); row locks serialise concurrent changes
 * and the schema's constraints and triggers are the final guarantee.
 */
function accessTx(db: DbClient): AccessTx {
  return {
    async getUser(id) {
      const u = await db.user.findUnique({ where: { id }, include: withRole });
      return u ? toUser(u) : null;
    },
    async getUsers(ids) {
      if (ids.length === 0) return [];
      return (await db.user.findMany({ where: { id: { in: [...ids] } }, include: withRole })).map(
        toUser,
      );
    },
    async searchCourseCreators(q, limit) {
      const rows = await db.user.findMany({
        where: {
          isActive: true,
          role: { name: 'COURSE_CREATOR' },
          ...(q
            ? {
                OR: [
                  { email: { contains: q, mode: 'insensitive' } },
                  { fullName: { contains: q, mode: 'insensitive' } },
                ],
              }
            : {}),
        },
        include: withRole,
        orderBy: { fullName: 'asc' },
        take: limit,
      });
      return rows.map(toUser);
    },

    async listEntitlements(userId) {
      const rows = await db.accessEntitlement.findMany({
        where: { userId },
        orderBy: { id: 'desc' },
      });
      return rows.map(toEntitlement);
    },
    async getEntitlement(id) {
      const e = await db.accessEntitlement.findUnique({ where: { id } });
      return e ? toEntitlement(e) : null;
    },
    async searchEntitlements(q) {
      const rows = await db.accessEntitlement.findMany({
        where: {
          ...(q.status ? { status: q.status } : {}),
          ...(q.userId ? { userId: q.userId } : {}),
          ...(q.cursor ? { id: { lt: q.cursor } } : {}),
        },
        orderBy: { id: 'desc' },
        take: q.limit,
      });
      return rows.map(toEntitlement);
    },

    async getCourse(id) {
      const c = await db.course.findUnique({ where: { id } });
      return c ? toCourse(c) : null;
    },
    async getCourses(ids) {
      if (ids.length === 0) return [];
      return (await db.course.findMany({ where: { id: { in: [...ids] } } })).map(toCourse);
    },
    async listOwnedCourses(ownerId, limit, cursor) {
      const rows = await db.course.findMany({
        where: { ownerId, ...(cursor ? { id: { lt: cursor } } : {}) },
        orderBy: { id: 'desc' },
        take: limit,
      });
      return rows.map(toCourse);
    },
    countOwnedCourses(ownerId) {
      return db.course.count({ where: { ownerId } });
    },
    async courseCodeExists(code) {
      return (await db.course.count({ where: { courseCode: code } })) > 0;
    },
    async listVersions(courseId) {
      return db.courseVersion.findMany({ where: { courseId }, orderBy: { versionNumber: 'asc' } });
    },
    async listVersionsForCourses(courseIds) {
      if (courseIds.length === 0) return [];
      return db.courseVersion.findMany({
        where: { courseId: { in: [...courseIds] } },
        orderBy: [{ courseId: 'asc' }, { versionNumber: 'asc' }],
      });
    },
    getVersion(courseId, versionId) {
      return db.courseVersion.findFirst({ where: { id: versionId, courseId } });
    },
    getVersionById(versionId) {
      return db.courseVersion.findUnique({ where: { id: versionId } });
    },
    listModules(versionId) {
      return db.courseModule.findMany({
        where: { courseVersionId: versionId },
        orderBy: { sequenceOrder: 'asc' },
      });
    },
    async findModulesInCourse(courseId, moduleIds) {
      if (moduleIds.length === 0) return [];
      return db.courseModule.findMany({
        where: { id: { in: [...moduleIds] }, courseVersion: { courseId } },
      });
    },
    async getModules(ids) {
      if (ids.length === 0) return [];
      return db.courseModule.findMany({ where: { id: { in: [...ids] } } });
    },
    async listVideos(moduleIds) {
      if (moduleIds.length === 0) return [];
      return db.video.findMany({
        where: { moduleId: { in: [...moduleIds] } },
        orderBy: [{ moduleId: 'asc' }, { sequenceOrder: 'asc' }],
      });
    },
    getVideo(id) {
      return db.video.findUnique({ where: { id } });
    },
    async listSegments(videoIds) {
      if (videoIds.length === 0) return [];
      return db.videoSegment.findMany({
        where: { videoId: { in: [...videoIds] } },
        orderBy: [{ videoId: 'asc' }, { startSeconds: 'asc' }],
      });
    },
    getSegment(id) {
      return db.videoSegment.findUnique({ where: { id } });
    },

    async getPermission(id) {
      const p = await db.courseCreatorPermission.findUnique({
        where: { id },
        include: withModules,
      });
      return p ? toPermission(p) : null;
    },
    async getActivePermission(courseId, creatorId) {
      const p = await db.courseCreatorPermission.findFirst({
        where: { courseId, creatorId, revokedAt: null },
        include: withModules,
      });
      return p ? toPermission(p) : null;
    },
    async listPermissionsForCourse(courseId, includeRevoked) {
      const rows = await db.courseCreatorPermission.findMany({
        where: { courseId, ...(includeRevoked ? {} : { revokedAt: null }) },
        include: withModules,
        orderBy: { id: 'desc' },
      });
      return rows.map(toPermission);
    },
    async listActivePermissionsForCreator(creatorId) {
      const rows = await db.courseCreatorPermission.findMany({
        where: { creatorId, revokedAt: null },
        include: withModules,
        orderBy: { id: 'desc' },
      });
      return rows.map(toPermission);
    },
    async listActivePermissionsOnOwnedCourses(ownerId) {
      const rows = await db.courseCreatorPermission.findMany({
        where: { revokedAt: null, course: { ownerId } },
        include: withModules,
        orderBy: { id: 'desc' },
      });
      return rows.map(toPermission);
    },

    // ── locks ──
    async lockUser(id) {
      await db.$queryRaw`SELECT id FROM "user" WHERE id = ${id}::uuid FOR UPDATE`;
      return this.getUser(id);
    },
    async lockUsersForShare(ids) {
      const unique = [...new Set(ids)].sort();
      if (unique.length === 0) return [];
      await db.$queryRaw`
        SELECT id FROM "user" WHERE id = ANY(${unique}::uuid[]) ORDER BY id FOR SHARE`;
      return this.getUsers(unique);
    },
    async lockEntitlement(id) {
      await db.$queryRaw`SELECT id FROM "access_entitlement" WHERE id = ${id}::uuid FOR UPDATE`;
      return this.getEntitlement(id);
    },
    async lockCourse(id) {
      await db.$queryRaw`SELECT id FROM "course" WHERE id = ${id}::uuid FOR SHARE`;
      return this.getCourse(id);
    },
    async lockVersion(courseId, versionId) {
      await db.$queryRaw`
        SELECT id FROM "course_version"
        WHERE id = ${versionId}::uuid AND course_id = ${courseId}::uuid FOR UPDATE`;
      return this.getVersion(courseId, versionId);
    },
    async lockCourseForUpdate(id) {
      await db.$queryRaw`SELECT id FROM "course" WHERE id = ${id}::uuid FOR UPDATE`;
      return this.getCourse(id);
    },
    async lockModule(versionId, moduleId) {
      await db.$queryRaw`
        SELECT id FROM "module"
        WHERE id = ${moduleId}::uuid AND course_version_id = ${versionId}::uuid FOR UPDATE`;
      return db.courseModule.findFirst({ where: { id: moduleId, courseVersionId: versionId } });
    },
    async lockVideo(id) {
      await db.$queryRaw`SELECT id FROM "video" WHERE id = ${id}::uuid FOR UPDATE`;
      return db.video.findUnique({ where: { id } });
    },
    async lockSegment(id) {
      await db.$queryRaw`SELECT id FROM "video_segment" WHERE id = ${id}::uuid FOR UPDATE`;
      return db.videoSegment.findUnique({ where: { id } });
    },
    async getAssessmentConfig(versionId) {
      const row = await db.assessmentConfig.findUnique({
        where: { courseVersionId: versionId },
        include: withRules,
      });
      return row ? toAssessment(row) : null;
    },
    async lockPermission(id) {
      await db.$queryRaw`SELECT id FROM "course_creator_permission" WHERE id = ${id}::uuid FOR UPDATE`;
      return this.getPermission(id);
    },

    // ── writes ──
    async insertEntitlement(data) {
      return toEntitlement(await db.accessEntitlement.create({ data }));
    },
    async updateEntitlement(id, change) {
      return toEntitlement(await db.accessEntitlement.update({ where: { id }, data: change }));
    },
    async insertCourse(data) {
      return toCourse(await db.course.create({ data }));
    },
    insertVersion(data) {
      return db.courseVersion.create({ data });
    },
    updateVersionStatus(id, change) {
      return db.courseVersion.update({ where: { id }, data: change });
    },
    insertModule(data) {
      return db.courseModule.create({ data });
    },
    async updateCourse(id, change) {
      return toCourse(await db.course.update({ where: { id }, data: change }));
    },
    insertVideo(data) {
      return db.video.create({ data });
    },
    updateVideo(id, change) {
      return db.video.update({ where: { id }, data: change });
    },
    async deleteVideo(id) {
      await db.video.delete({ where: { id } });
    },
    insertSegment(data) {
      return db.videoSegment.create({ data });
    },
    updateSegment(id, change) {
      return db.videoSegment.update({ where: { id }, data: change });
    },
    async deleteSegment(id) {
      await db.videoSegment.delete({ where: { id } });
    },
    async reorderVideos(moduleId, orderedIds) {
      // Two passes keep UNIQUE (module_id, sequence_order) valid at every statement:
      // move everything out of the way first, then write the final positions.
      const OFFSET = 10_000;
      for (const [i, id] of orderedIds.entries()) {
        await db.video.update({ where: { id, moduleId }, data: { sequenceOrder: OFFSET + i } });
      }
      for (const [i, id] of orderedIds.entries()) {
        await db.video.update({ where: { id, moduleId }, data: { sequenceOrder: i + 1 } });
      }
    },
    async insertPermission(data) {
      const { moduleIds, ...grant } = data;
      const created = await db.courseCreatorPermission.create({ data: grant });
      if (moduleIds.length) {
        // Composite keys (permission_id, course_version_id) and (module_id, course_version_id)
        // make a module of another version or course impossible to attach.
        await db.creatorPermissionModule.createMany({
          data: moduleIds.map((moduleId) => ({
            permissionId: created.id,
            moduleId,
            courseVersionId: data.courseVersionId!,
          })),
        });
      }
      return (await this.getPermission(created.id))!;
    },
    async revokePermission(id, change) {
      const updated = await db.courseCreatorPermission.update({
        where: { id },
        data: {
          revokedAt: change.revokedAt,
          revokedById: change.revokedById,
          revocationReason: change.reason,
        },
        include: withModules,
      });
      return toPermission(updated);
    },
    async saveAssessmentConfig(data) {
      const { rules, courseVersionId, ...settings } = data;
      // Rules are replaced as a whole. The triggers refuse all of this unless the version is
      // still a DRAFT, so a published version's settings can never change.
      const config = await db.assessmentConfig.upsert({
        where: { courseVersionId },
        create: { courseVersionId, ...settings },
        update: settings,
      });
      await db.assessmentSelectionRule.deleteMany({ where: { assessmentConfigId: config.id } });
      if (rules.length) {
        await db.assessmentSelectionRule.createMany({
          data: rules.map((r, i) => ({
            assessmentConfigId: config.id,
            sequenceOrder: i + 1,
            topic: r.topic,
            difficulty: r.difficulty,
            questionCount: r.questionCount,
          })),
        });
      }
      return (await this.getAssessmentConfig(courseVersionId))!;
    },
    async audit(event) {
      await writeAudit(db, event);
    },
  };
}

function writeAudit(db: DbClient, event: AuditInput) {
  return recordAuditEvent(db, {
    action: event.action,
    actorId: event.actorId,
    targetType: event.targetType,
    targetId: event.targetId,
    ...(event.reason ? { reason: event.reason } : {}),
    ...(event.metadata ? { metadata: event.metadata as Prisma.InputJsonObject } : {}),
    ...(event.requestId ? { requestId: event.requestId } : {}),
    ...(event.ip ? { ip: event.ip } : {}),
  });
}

export class PrismaAccessStore implements AccessStore {
  private readonly prisma: () => PrismaClient;

  constructor(prisma: () => PrismaClient) {
    this.prisma = prisma;
  }

  get read() {
    return accessTx(this.prisma());
  }

  transaction<T>(fn: (tx: AccessTx) => Promise<T>): Promise<T> {
    return this.prisma().$transaction((tx) => fn(accessTx(tx)));
  }

  /** Separate connection, so the event survives the rollback of the denied operation. */
  async auditBestEffort(event: AuditInput): Promise<void> {
    try {
      await writeAudit(this.prisma(), event);
    } catch (err) {
      logger.warn({ action: event.action, err: (err as Error).name }, 'Audit write failed');
    }
  }
}

/** Adapter used by the role-change hook inside PrismaUserAdmin's transaction. */
export const accessTxFor = (tx: Prisma.TransactionClient): AccessTx => accessTx(tx);
