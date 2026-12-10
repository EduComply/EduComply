/**
 * Phase 2 PostgreSQL adapter and schema rules against the configured DATABASE_URL. Every test
 * runs inside a transaction that is rolled back. Requires migration 20261205010000.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Prisma } from '../../src/generated/prisma/client.js';
import { AccessService } from '../../src/modules/access/application/accessService.js';
import type { Clock } from '../../src/modules/access/application/ports.js';
import { PrismaAccessStore } from '../../src/modules/access/infrastructure/prismaAccessStore.js';
import type { AuthUser } from '../../src/modules/auth/application/ports.js';
import { CourseService } from '../../src/modules/courses/application/courseService.js';
import { revokeOnRoleChange } from '../../src/composition.js';
import { seedRoles } from '../../src/modules/users/infrastructure/roleRepository.js';
import { PrismaUserAdmin } from '../../src/modules/users/infrastructure/prismaUserAdmin.js';
import { toAuthUser } from '../../src/modules/users/infrastructure/prismaUserDirectory.js';
import { createUser } from '../../src/modules/users/infrastructure/userRepository.js';
import type { RoleName } from '../../src/modules/users/domain/roles.js';
import { toHttpError } from '../../src/shared/infrastructure/database/errors.js';
import { disconnectPrisma, getPrisma } from '../../src/shared/infrastructure/database/prisma.js';
import { asClient, expectDbError, inRollback, testIds } from './helpers.js';

const clock: Clock = { now: () => new Date() };
const ctx = { requestId: 'db-test' };

beforeAll(async () => {
  await seedRoles(getPrisma());
});
afterAll(async () => {
  await disconnectPrisma();
});

async function person(tx: Prisma.TransactionClient, role: RoleName): Promise<AuthUser> {
  const ids = testIds();
  const user = await createUser(tx, {
    email: ids.email,
    fullName: `${role} test`,
    userType: 'STAFF',
    roleName: role,
  });
  return toAuthUser(user);
}

function services(tx: Prisma.TransactionClient) {
  const store = new PrismaAccessStore(() => asClient(tx));
  const access = new AccessService(store, clock);
  const courses = new CourseService(store, clock, (db, list) => access.permissionViews(db, list));
  return { store, access, courses };
}

const flags = { canView: true, canEditVideos: true, canEditQuizzes: false, canSubmit: true };

describe('PrismaAccessStore (rolled back)', () => {
  it('Admin entitlement → owned course → module → selected-module grant, with audit in the same transaction', async () => {
    await inRollback(async (tx) => {
      const { access, courses } = services(tx);
      const admin = await person(tx, 'ADMIN');
      const teacher = await person(tx, 'TEACHER');
      const creator = await person(tx, 'COURSE_CREATOR');

      const ent = await access.grantEntitlement(
        admin,
        teacher.id,
        { canCreateCourse: true, canPublishCourse: true, activate: true, reason: 'db test grant' },
        ctx,
      );
      expect(ent).toMatchObject({ status: 'ACTIVE', effective: true });

      const course = await courses.create(teacher, { title: 'DB Course' }, ctx);
      expect(course.ownerId).toBe(teacher.id);
      const versionId = course.draftVersionId!;
      const m1 = await courses.createModule(teacher, course.id, versionId, { title: 'M1' }, ctx);
      const m2 = await courses.createModule(teacher, course.id, versionId, { title: 'M2' }, ctx);
      expect([m1.sequenceOrder, m2.sequenceOrder]).toEqual([1, 2]);

      const grant = await access.grantPermission(
        teacher,
        course.id,
        creator.id,
        { ...flags, scopeType: 'SELECTED_MODULES', courseVersionId: versionId, moduleIds: [m2.id] },
        ctx,
      );
      expect(grant.modules.map((m) => m.id)).toEqual([m2.id]);
      // The deferred "at least one module" constraint holds at commit time.
      await tx.$executeRawUnsafe('SET CONSTRAINTS ALL IMMEDIATE');

      const version = await courses.getVersion(creator, course.id, versionId);
      expect(version.modules.map((m) => m.id)).toEqual([m2.id]);

      const actions = await tx.auditEvent.findMany({
        where: { requestId: 'db-test', actorId: { in: [admin.id, teacher.id] } },
        select: { action: true },
      });
      expect(actions.map((a) => a.action)).toEqual(
        expect.arrayContaining([
          'entitlement.granted',
          'course.created',
          'module.created',
          'creator_permission.granted',
        ]),
      );
    });
  });

  it('the database rejects a second open entitlement and a duplicate active grant (409)', async () => {
    await inRollback(async (tx) => {
      const admin = await person(tx, 'ADMIN');
      const teacher = await person(tx, 'TEACHER');
      const creator = await person(tx, 'COURSE_CREATOR');
      await tx.accessEntitlement.create({
        data: {
          userId: teacher.id,
          grantedById: admin.id,
          source: 'ADMIN_AUTHORIZATION',
          canCreateCourse: true,
          canPublishCourse: false,
          status: 'PENDING',
        },
      });
      const dupEnt = await expectDbError(tx, () =>
        tx.accessEntitlement.create({
          data: {
            userId: teacher.id,
            grantedById: admin.id,
            source: 'ADMIN_AUTHORIZATION',
            canCreateCourse: true,
            canPublishCourse: false,
            status: 'PENDING',
          },
        }),
      );
      expect(toHttpError(dupEnt)?.status).toBe(409);

      const course = await tx.course.create({
        data: {
          ownerId: teacher.id,
          createdById: teacher.id,
          courseCode: `DB-${testIds().subject.slice(4, 10).toUpperCase()}`,
          title: 'x',
        },
      });
      await tx.courseCreatorPermission.create({
        data: {
          courseId: course.id,
          creatorId: creator.id,
          grantedById: teacher.id,
          scopeType: 'ENTIRE_COURSE',
        },
      });
      const dupGrant = await expectDbError(tx, () =>
        tx.courseCreatorPermission.create({
          data: {
            courseId: course.id,
            creatorId: creator.id,
            grantedById: teacher.id,
            scopeType: 'ENTIRE_COURSE',
          },
        }),
      );
      expect(toHttpError(dupGrant)?.status).toBe(409);
    });
  });

  it('a role change through PrismaUserAdmin revokes grants and entitlements in the same transaction', async () => {
    await inRollback(async (tx) => {
      const { access, courses } = services(tx);
      const admin = await person(tx, 'ADMIN');
      const teacher = await person(tx, 'TEACHER');
      const creator = await person(tx, 'COURSE_CREATOR');
      await access.grantEntitlement(
        admin,
        teacher.id,
        { canCreateCourse: true, canPublishCourse: true, activate: true, reason: 'db test grant' },
        ctx,
      );
      await access.grantEntitlement(
        admin,
        creator.id,
        { canCreateCourse: true, canPublishCourse: false, activate: true, reason: 'db test grant' },
        ctx,
      );
      const course = await courses.create(teacher, { title: 'Role change' }, ctx);
      await access.grantPermission(
        teacher,
        course.id,
        creator.id,
        { ...flags, scopeType: 'ENTIRE_COURSE' },
        ctx,
      );

      const admins = new PrismaUserAdmin(() => asClient(tx), revokeOnRoleChange);
      // A second admin exists in the shared database or in this transaction.
      await person(tx, 'ADMIN');
      await admins.changeRole({
        actor: admin,
        userId: creator.id,
        role: 'LEARNER',
        reason: 'role change test',
        ctx,
      });

      expect(
        await tx.courseCreatorPermission.count({
          where: { creatorId: creator.id, revokedAt: null },
        }),
      ).toBe(0);
      expect(
        await tx.accessEntitlement.count({
          where: { userId: creator.id, status: { in: ['PENDING', 'ACTIVE'] } },
        }),
      ).toBe(0);
    });
  });

  it('development-fixture entitlements are refused unless the database is marked development/test (F-02)', async () => {
    await inRollback(async (tx) => {
      const teacher = await person(tx, 'TEACHER');
      const fixture = {
        userId: teacher.id,
        source: 'DEVELOPMENT_FIXTURE' as const,
        canCreateCourse: true,
        canPublishCourse: true,
        status: 'ACTIVE' as const,
        activatedAt: new Date(),
      };
      // Marker changes are rolled back with the rest of the test.
      await tx.deploymentEnvironment.update({ where: { id: 1 }, data: { name: 'production' } });
      const refused = await expectDbError(tx, () => tx.accessEntitlement.create({ data: fixture }));
      expect(String((refused as Error).message)).toMatch(
        /development-fixture entitlements are disabled/,
      );
      // An Admin authorization is unaffected by the marker.
      await tx.accessEntitlement.create({
        data: {
          ...fixture,
          source: 'ADMIN_AUTHORIZATION',
          grantedById: (await person(tx, 'ADMIN')).id,
          userId: (await person(tx, 'TEACHER')).id,
        },
      });

      await tx.deploymentEnvironment.update({ where: { id: 1 }, data: { name: 'development' } });
      await expect(tx.accessEntitlement.create({ data: fixture })).resolves.toMatchObject({
        source: 'DEVELOPMENT_FIXTURE',
      });

      // The marker cannot be removed to switch the guard off (restrict_violation trigger).
      await expectDbError(tx, () => tx.deploymentEnvironment.delete({ where: { id: 1 } }));
      expect(await tx.deploymentEnvironment.count()).toBe(1);
    });
  });

  it('a published version is immutable at the database level', async () => {
    await inRollback(async (tx) => {
      const teacher = await person(tx, 'TEACHER');
      const course = await tx.course.create({
        data: {
          ownerId: teacher.id,
          createdById: teacher.id,
          courseCode: `IM-${testIds().subject.slice(4, 10).toUpperCase()}`,
          title: 'Immutable',
        },
      });
      const version = await tx.courseVersion.create({
        data: { courseId: course.id, versionNumber: 1, title: 'v1', createdById: teacher.id },
      });
      await tx.courseVersion.update({
        where: { id: version.id },
        data: { status: 'PUBLISHED', publishedAt: new Date(), contentHash: 'a'.repeat(64) },
      });
      const err = await expectDbError(tx, () =>
        tx.courseVersion.update({ where: { id: version.id }, data: { title: 'changed' } }),
      );
      expect(err).toBeInstanceOf(Error);
      expect(toHttpError(err)?.status).toBe(409);
    });
  });
});
