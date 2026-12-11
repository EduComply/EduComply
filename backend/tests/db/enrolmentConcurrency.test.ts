/**
 * Concurrency regressions for SCRUM-20 (committed transactions):
 *  1. Two concurrent assignments of the same learners never create two active enrolments or a
 *     second notification (partial unique index + ON CONFLICT DO NOTHING).
 *  2. Demoting a learner while they are being assigned never leaves an enrolment for an
 *     account that is no longer a LEARNER (learner rows are locked FOR SHARE, F-01 pattern;
 *     the enrolment trigger re-checks the role).
 *
 * Phase 2 rows can never be deleted, so this suite COMMITS data and runs only against a
 * database explicitly marked "test" (as CI does) — never against shared data.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { revokeOnRoleChange } from '../../src/composition.js';
import { AccessService } from '../../src/modules/access/application/accessService.js';
import { systemClock } from '../../src/modules/access/application/ports.js';
import { PrismaAccessStore } from '../../src/modules/access/infrastructure/prismaAccessStore.js';
import type { AuthUser } from '../../src/modules/auth/application/ports.js';
import { CourseService } from '../../src/modules/courses/application/courseService.js';
import { EnrolmentService } from '../../src/modules/enrolments/application/enrolmentService.js';
import { PrismaEnrolmentStore } from '../../src/modules/enrolments/infrastructure/prismaEnrolmentStore.js';
import type { RoleName } from '../../src/modules/users/domain/roles.js';
import { seedRoles } from '../../src/modules/users/infrastructure/roleRepository.js';
import { PrismaUserAdmin } from '../../src/modules/users/infrastructure/prismaUserAdmin.js';
import { toAuthUser } from '../../src/modules/users/infrastructure/prismaUserDirectory.js';
import { createUser } from '../../src/modules/users/infrastructure/userRepository.js';
import { readDeploymentEnvironment } from '../../src/shared/infrastructure/database/deploymentEnvironment.js';
import { disconnectPrisma, getPrisma } from '../../src/shared/infrastructure/database/prisma.js';
import { testIds } from './helpers.js';

const marker = await readDeploymentEnvironment(getPrisma());
const ctx = { requestId: 'db-enrolment-race' };
const ITERATIONS = 8;

afterAll(async () => {
  await disconnectPrisma();
});

async function person(role: RoleName): Promise<AuthUser> {
  const ids = testIds();
  return toAuthUser(
    await createUser(getPrisma(), {
      email: ids.email,
      fullName: `${role} enrolment race test`,
      userType: 'STAFF',
      roleName: role,
    }),
  );
}

describe.runIf(marker === 'test')('assignment races (committed)', () => {
  const store = new PrismaAccessStore(getPrisma);
  const access = new AccessService(store, systemClock);
  const courses = new CourseService(store, systemClock, (db, list) =>
    access.permissionViews(db, list),
  );
  const enrolments = new EnrolmentService(new PrismaEnrolmentStore(getPrisma, store), systemClock);
  const admins = new PrismaUserAdmin(getPrisma, revokeOnRoleChange);

  async function publishedCourse(admin: AuthUser) {
    const teacher = await person('TEACHER');
    await access.grantEntitlement(
      admin,
      teacher.id,
      { canCreateCourse: true, canPublishCourse: true, activate: true, reason: 'race test' },
      ctx,
    );
    const course = await courses.create(teacher, { title: 'Race course' }, ctx);
    await getPrisma().$executeRaw`
      UPDATE "course_version" SET status = 'PUBLISHED', published_at = now(),
        content_hash = ${'b'.repeat(64)} WHERE id = ${course.draftVersionId!}::uuid`;
    await getPrisma()
      .$executeRaw`UPDATE "course" SET status = 'PUBLISHED' WHERE id = ${course.id}::uuid`;
    return { teacher, course };
  }

  it('two concurrent assignments of the same learners: one enrolment and one notification each', async () => {
    await seedRoles(getPrisma());
    const admin = await person('ADMIN');
    for (let i = 0; i < ITERATIONS; i++) {
      const { teacher, course } = await publishedCourse(admin);
      const learners = [await person('LEARNER'), await person('LEARNER')];
      const ids = learners.map((l) => l.id);
      const results = await Promise.allSettled([
        enrolments.assign(teacher, course.id, ids, ctx),
        enrolments.assign(teacher, course.id, [...ids].reverse(), ctx),
      ]);
      expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
      const assigned = results.flatMap((r) => (r.status === 'fulfilled' ? r.value.assigned : []));
      expect(assigned).toHaveLength(2);
      for (const id of ids) {
        expect(
          await getPrisma().enrolment.count({ where: { courseId: course.id, learnerId: id } }),
        ).toBe(1);
        expect(
          await getPrisma().notification.count({ where: { courseId: course.id, userId: id } }),
        ).toBe(1);
      }
    }
  }, 120_000);

  it('demoting a learner during assignment never leaves an enrolment for a non-learner', async () => {
    const admin = await person('ADMIN');
    let stale = 0;
    for (let i = 0; i < ITERATIONS; i++) {
      const { teacher, course } = await publishedCourse(admin);
      const learner = await person('LEARNER');
      await Promise.allSettled([
        enrolments.assign(teacher, course.id, [learner.id], ctx),
        admins.changeRole({
          actor: admin,
          userId: learner.id,
          role: 'COURSE_CREATOR',
          reason: 'race test promotion',
          ctx,
        }),
      ]);
      const rows = await getPrisma().enrolment.findMany({
        where: { courseId: course.id },
        include: { learner: { include: { role: true } } },
      });
      // An enrolment may exist only if it committed BEFORE the role change; the role change
      // then committed afterwards. Either way the enrolment was valid when it was written:
      // the assignment saw the learner row locked FOR SHARE, so the role cannot have changed
      // between the check and the insert.
      const createdAudit = await getPrisma().auditEvent.findMany({
        where: {
          OR: [
            { action: 'enrolment.created', metadata: { path: ['learnerId'], equals: learner.id } },
            { action: 'user.role_changed', targetId: learner.id },
          ],
        },
        orderBy: { id: 'asc' },
        select: { action: true },
      });
      if (rows.length > 0 && createdAudit[0]?.action !== 'enrolment.created') stale += 1;
    }
    expect(stale).toBe(0);
  }, 120_000);
});
