/**
 * Concurrency regression for SCRUM-18 (same pattern as the F-01 fix): a delegated Course
 * Creator's question write that races the Teacher revoking the grant must never commit on a
 * grant that was already revoked.
 *
 * The write reads the grant FOR SHARE inside its transaction, so the revoke (an UPDATE of the
 * same row) waits until the write commits, or the write waits until the revoke commits and
 * then sees no grant (404). Either way every committed question.created audit event comes
 * before the creator_permission.revoked event (audit ids are taken in commit-relevant order:
 * each transaction writes its audit row while holding the conflicting row lock).
 *
 * Races need separately committed transactions, and these rows can never be deleted, so this
 * suite COMMITS data and runs only against a database marked "test" (as CI does).
 */
import { afterAll, describe, expect, it } from 'vitest';
import { AccessService } from '../../src/modules/access/application/accessService.js';
import { systemClock } from '../../src/modules/access/application/ports.js';
import { PrismaAccessStore } from '../../src/modules/access/infrastructure/prismaAccessStore.js';
import type { AuthUser } from '../../src/modules/auth/application/ports.js';
import { CourseService } from '../../src/modules/courses/application/courseService.js';
import { QuestionBankService } from '../../src/modules/questionBanks/application/questionBankService.js';
import { PrismaQuestionBankStore } from '../../src/modules/questionBanks/infrastructure/prismaQuestionBankStore.js';
import type { RoleName } from '../../src/modules/users/domain/roles.js';
import { seedRoles } from '../../src/modules/users/infrastructure/roleRepository.js';
import { toAuthUser } from '../../src/modules/users/infrastructure/prismaUserDirectory.js';
import { createUser } from '../../src/modules/users/infrastructure/userRepository.js';
import { readDeploymentEnvironment } from '../../src/shared/infrastructure/database/deploymentEnvironment.js';
import { disconnectPrisma, getPrisma } from '../../src/shared/infrastructure/database/prisma.js';
import { testIds } from './helpers.js';

const marker = await readDeploymentEnvironment(getPrisma());
const ctx = { requestId: 'db-question-bank-race' };
const ITERATIONS = 12;

afterAll(async () => {
  await disconnectPrisma();
});

async function person(role: RoleName): Promise<AuthUser> {
  const ids = testIds();
  return toAuthUser(
    await createUser(getPrisma(), {
      email: ids.email,
      fullName: `${role} bank race test`,
      userType: 'STAFF',
      roleName: role,
    }),
  );
}

describe.runIf(marker === 'test')('question write vs concurrent grant revoke (committed)', () => {
  const store = new PrismaAccessStore(getPrisma);
  const access = new AccessService(store, systemClock);
  const courses = new CourseService(store, systemClock, (db, list) =>
    access.permissionViews(db, list),
  );
  const banks = new QuestionBankService(new PrismaQuestionBankStore(getPrisma, store), systemClock);

  it('never commits a delegate question after the grant was revoked', async () => {
    await seedRoles(getPrisma());
    const admin = await person('ADMIN');
    let committed = 0;
    let refused = 0;
    for (let i = 0; i < ITERATIONS; i++) {
      const teacher = await person('TEACHER');
      const creator = await person('COURSE_CREATOR');
      await access.grantEntitlement(
        admin,
        teacher.id,
        { canCreateCourse: true, canPublishCourse: false, activate: true, reason: 'race test' },
        ctx,
      );
      const course = await courses.create(teacher, { title: 'Bank race' }, ctx);
      const bank = await banks.createBank(teacher, course.id, { name: 'Race' }, ctx);
      const grant = await access.grantPermission(
        teacher,
        course.id,
        creator.id,
        {
          scopeType: 'ENTIRE_COURSE',
          canView: true,
          canEditVideos: false,
          canEditQuizzes: true,
          canSubmit: false,
        },
        ctx,
      );
      const [write] = await Promise.allSettled([
        banks.createQuestion(
          creator,
          course.id,
          bank.id,
          {
            type: 'TRUE_FALSE',
            prompt: 'Race?',
            topic: null,
            difficulty: 'EASY',
            explanation: null,
            correctAnswer: true,
          },
          ctx,
        ),
        access.revokePermission(teacher, grant.id, 'race test revoke', ctx),
      ]);
      if (write.status === 'fulfilled') committed += 1;
      else {
        expect(write.reason).toMatchObject({ status: 404 });
        refused += 1;
      }
      const events = await getPrisma().auditEvent.findMany({
        where: {
          OR: [
            { action: 'question.created', actorId: creator.id },
            { action: 'creator_permission.revoked', targetId: grant.id },
          ],
        },
        orderBy: { id: 'asc' },
        select: { action: true },
      });
      // A committed question always precedes the revocation, never follows it.
      expect(events.at(-1)?.action).toBe('creator_permission.revoked');
      const questions = await getPrisma().question.count({
        where: { bankId: bank.id, createdById: creator.id },
      });
      expect(questions).toBe(write.status === 'fulfilled' ? 1 : 0);
    }
    expect(committed + refused).toBe(ITERATIONS);
  }, 120_000);
});
