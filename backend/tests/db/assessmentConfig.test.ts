/**
 * SCRUM-19 — assessment settings in PostgreSQL (rolled back). Requires migration
 * 20261210160350_assessment_config.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Prisma } from '../../src/generated/prisma/client.js';
import { AccessService } from '../../src/modules/access/application/accessService.js';
import type { Clock } from '../../src/modules/access/application/ports.js';
import { PrismaAccessStore } from '../../src/modules/access/infrastructure/prismaAccessStore.js';
import type { AuthUser } from '../../src/modules/auth/application/ports.js';
import { CourseService } from '../../src/modules/courses/application/courseService.js';
import type { AssessmentSettings } from '../../src/modules/courses/domain/assessmentConfig.js';
import { seedRoles } from '../../src/modules/users/infrastructure/roleRepository.js';
import { toAuthUser } from '../../src/modules/users/infrastructure/prismaUserDirectory.js';
import { createUser } from '../../src/modules/users/infrastructure/userRepository.js';
import type { RoleName } from '../../src/modules/users/domain/roles.js';
import { toHttpError } from '../../src/shared/infrastructure/database/errors.js';
import { disconnectPrisma, getPrisma } from '../../src/shared/infrastructure/database/prisma.js';
import { asClient, expectDbError, inRollback, testIds } from './helpers.js';

const clock: Clock = { now: () => new Date() };
const ctx = { requestId: 'db-test-scrum-19' };

beforeAll(async () => {
  await seedRoles(getPrisma());
});
afterAll(async () => {
  await disconnectPrisma();
});

async function person(tx: Prisma.TransactionClient, role: RoleName): Promise<AuthUser> {
  const user = await createUser(tx, {
    email: testIds().email,
    fullName: `${role} test`,
    userType: 'STAFF',
    roleName: role,
  });
  return toAuthUser(user);
}

async function draftCourse(tx: Prisma.TransactionClient) {
  const store = new PrismaAccessStore(() => asClient(tx));
  const access = new AccessService(store, clock);
  const courses = new CourseService(store, clock, (db, list) => access.permissionViews(db, list));
  const admin = await person(tx, 'ADMIN');
  const teacher = await person(tx, 'TEACHER');
  await access.grantEntitlement(
    admin,
    teacher.id,
    { canCreateCourse: true, canPublishCourse: true, activate: true, reason: 'db test grant' },
    ctx,
  );
  const course = await courses.create(teacher, { title: 'Assessment DB course' }, ctx);
  return { courses, teacher, courseId: course.id, versionId: course.draftVersionId! };
}

const settings: AssessmentSettings = {
  passMarkPercent: 70,
  maxAttempts: 3,
  questionCount: 8,
  selectionMode: 'RANDOM',
  questionBankId: null,
  rules: [
    { topic: 'Consent', difficulty: null, questionCount: 5 },
    { topic: null, difficulty: 'HARD', questionCount: 3 },
  ],
};

const publish = (tx: Prisma.TransactionClient, versionId: string) =>
  tx.courseVersion.update({
    where: { id: versionId },
    data: { status: 'PUBLISHED', publishedAt: new Date(), contentHash: 'b'.repeat(64) },
  });

describe('assessment settings in PostgreSQL (rolled back)', () => {
  it('saves, replaces rules in order and audits in the same transaction', async () => {
    await inRollback(async (tx) => {
      const { courses, teacher, courseId, versionId } = await draftCourse(tx);
      const first = await courses.saveAssessmentConfig(teacher, courseId, versionId, settings, ctx);
      expect(first.rules.map((r) => r.questionCount)).toEqual([5, 3]);

      const second = await courses.saveAssessmentConfig(
        teacher,
        courseId,
        versionId,
        {
          ...settings,
          questionCount: 4,
          rules: [{ topic: 'Bystanders', difficulty: 'EASY', questionCount: 4 }],
        },
        ctx,
      );
      expect(second.id).toBe(first.id);
      expect(second.rules).toEqual([{ topic: 'Bystanders', difficulty: 'EASY', questionCount: 4 }]);
      expect(
        await tx.assessmentSelectionRule.count({ where: { assessmentConfigId: first.id } }),
      ).toBe(1);

      const audits = await tx.auditEvent.findMany({
        where: { action: 'assessment_config.updated', targetId: versionId },
      });
      expect(audits).toHaveLength(2);
    });
  });

  it('a published version’s settings and rules are immutable at the database level', async () => {
    await inRollback(async (tx) => {
      const { courses, teacher, courseId, versionId } = await draftCourse(tx);
      const saved = await courses.saveAssessmentConfig(teacher, courseId, versionId, settings, ctx);
      await publish(tx, versionId);

      for (const attempt of [
        () => tx.assessmentConfig.update({ where: { id: saved.id }, data: { passMarkPercent: 1 } }),
        () => tx.assessmentConfig.delete({ where: { id: saved.id } }),
        () => tx.assessmentSelectionRule.deleteMany({ where: { assessmentConfigId: saved.id } }),
        () =>
          tx.assessmentSelectionRule.create({
            data: {
              assessmentConfigId: saved.id,
              sequenceOrder: 9,
              topic: 'Late',
              questionCount: 1,
            },
          }),
      ]) {
        const err = await expectDbError(tx, attempt);
        expect(toHttpError(err)?.status).toBe(409);
      }
      expect(
        await courses
          .saveAssessmentConfig(teacher, courseId, versionId, settings, ctx)
          .catch((e: { status: number }) => e.status),
      ).toBe(409);
    });
  });

  it('settings cannot be added to a published version, and CHECK constraints hold', async () => {
    await inRollback(async (tx) => {
      const { teacher, versionId } = await draftCourse(tx);
      const row = (data: Partial<Prisma.AssessmentConfigUncheckedCreateInput>) => () =>
        tx.assessmentConfig.create({
          data: {
            courseVersionId: versionId,
            passMarkPercent: 50,
            maxAttempts: 1,
            questionCount: 1,
            updatedById: teacher.id,
            ...data,
          },
        });
      for (const bad of [{ passMarkPercent: 101 }, { maxAttempts: 0 }, { questionCount: 0 }]) {
        expect(toHttpError(await expectDbError(tx, row(bad)))?.status).toBeGreaterThanOrEqual(400);
      }
      const config = await row({})();
      const err = await expectDbError(tx, () =>
        tx.assessmentSelectionRule.create({
          data: { assessmentConfigId: config.id, sequenceOrder: 1, questionCount: 1 },
        }),
      );
      expect(err).toBeInstanceOf(Error);

      await tx.assessmentConfig.delete({ where: { id: config.id } });
      await publish(tx, versionId);
      expect(toHttpError(await expectDbError(tx, row({})))?.status).toBe(409);
    });
  });
});
