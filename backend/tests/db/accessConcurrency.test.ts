/**
 * Concurrency regression for review finding F-01: a Teacher → Course Creator grant that races a
 * role change of either party must never leave an ACTIVE grant whose grantor is no longer a
 * TEACHER or whose recipient is no longer a COURSE_CREATOR.
 *
 * Races need real, separately committed transactions, and Phase 2 rows can never be deleted
 * (database triggers), so this suite COMMITS data. It therefore runs only against a database
 * explicitly marked "test" (`npm run db:set-environment -- --name test …`, as CI does for its
 * throwaway database) and is skipped everywhere else — never against shared data.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { revokeOnRoleChange } from '../../src/composition.js';
import { AccessService } from '../../src/modules/access/application/accessService.js';
import { systemClock } from '../../src/modules/access/application/ports.js';
import { PrismaAccessStore } from '../../src/modules/access/infrastructure/prismaAccessStore.js';
import type { AuthUser } from '../../src/modules/auth/application/ports.js';
import { CourseService } from '../../src/modules/courses/application/courseService.js';
import type { RoleName } from '../../src/modules/users/domain/roles.js';
import { seedRoles } from '../../src/modules/users/infrastructure/roleRepository.js';
import { PrismaUserAdmin } from '../../src/modules/users/infrastructure/prismaUserAdmin.js';
import { toAuthUser } from '../../src/modules/users/infrastructure/prismaUserDirectory.js';
import { createUser } from '../../src/modules/users/infrastructure/userRepository.js';
import { readDeploymentEnvironment } from '../../src/shared/infrastructure/database/deploymentEnvironment.js';
import { disconnectPrisma, getPrisma } from '../../src/shared/infrastructure/database/prisma.js';
import { testIds } from './helpers.js';

const marker = await readDeploymentEnvironment(getPrisma());
const ctx = { requestId: 'db-concurrency-test' };
const ITERATIONS = 12;

afterAll(async () => {
  await disconnectPrisma();
});

async function person(role: RoleName): Promise<AuthUser> {
  const ids = testIds();
  return toAuthUser(
    await createUser(getPrisma(), {
      email: ids.email,
      fullName: `${role} race test`,
      userType: 'STAFF',
      roleName: role,
    }),
  );
}

describe.runIf(marker === 'test')('delegation grant vs concurrent role change (committed)', () => {
  const store = new PrismaAccessStore(getPrisma);
  const access = new AccessService(store, systemClock);
  const courses = new CourseService(store, systemClock, (db, list) =>
    access.permissionViews(db, list),
  );
  const admins = new PrismaUserAdmin(getPrisma, revokeOnRoleChange);

  it.each([
    ['the granting Teacher', 'teacher'],
    ['the receiving Course Creator', 'creator'],
  ] as const)(
    'demoting %s while a grant is written never leaves a stale active grant',
    async (_label, who) => {
      await seedRoles(getPrisma());
      const admin = await person('ADMIN');
      let stale = 0;
      for (let i = 0; i < ITERATIONS; i++) {
        const teacher = await person('TEACHER');
        const creator = await person('COURSE_CREATOR');
        await access.grantEntitlement(
          admin,
          teacher.id,
          { canCreateCourse: true, canPublishCourse: false, activate: true, reason: 'race test' },
          ctx,
        );
        const course = await courses.create(teacher, { title: 'Race test' }, ctx);
        await Promise.allSettled([
          access.grantPermission(
            teacher,
            course.id,
            creator.id,
            {
              scopeType: 'ENTIRE_COURSE',
              canView: true,
              canEditVideos: true,
              canEditQuizzes: false,
              canSubmit: false,
            },
            ctx,
          ),
          admins.changeRole({
            actor: admin,
            userId: (who === 'teacher' ? teacher : creator).id,
            role: 'LEARNER',
            reason: 'race test demotion',
            ctx,
          }),
        ]);
        const active = await getPrisma().courseCreatorPermission.findMany({
          where: { courseId: course.id, revokedAt: null },
          include: { grantedBy: { include: { role: true } }, creator: { include: { role: true } } },
        });
        stale += active.filter(
          (p) => p.grantedBy.role.name !== 'TEACHER' || p.creator.role.name !== 'COURSE_CREATOR',
        ).length;
      }
      expect(stale).toBe(0);
    },
    120_000,
  );
});
