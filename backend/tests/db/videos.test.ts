/**
 * SCRUM-17 video lessons against the configured DATABASE_URL. Every test runs inside a
 * transaction that is rolled back. Requires migration 20261211000000_video_lessons.
 * Run only on your own database (npm run test:db), never on the shared one.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Prisma } from '../../src/generated/prisma/client.js';
import { AccessService } from '../../src/modules/access/application/accessService.js';
import type { Clock } from '../../src/modules/access/application/ports.js';
import { PrismaAccessStore } from '../../src/modules/access/infrastructure/prismaAccessStore.js';
import type { AuthUser } from '../../src/modules/auth/application/ports.js';
import { CourseService } from '../../src/modules/courses/application/courseService.js';
import { VideoService } from '../../src/modules/courses/application/videoService.js';
import { seedRoles } from '../../src/modules/users/infrastructure/roleRepository.js';
import { toAuthUser } from '../../src/modules/users/infrastructure/prismaUserDirectory.js';
import { createUser } from '../../src/modules/users/infrastructure/userRepository.js';
import type { RoleName } from '../../src/modules/users/domain/roles.js';
import { disconnectPrisma, getPrisma } from '../../src/shared/infrastructure/database/prisma.js';
import { asClient, expectDbError, inRollback, testIds } from './helpers.js';

const clock: Clock = { now: () => new Date() };
const ctx = { requestId: 'db-test-videos' };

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

/** A teacher with an active entitlement, a draft course with one module, and the services. */
async function setup(tx: Prisma.TransactionClient) {
  const store = new PrismaAccessStore(() => asClient(tx));
  const access = new AccessService(store, clock);
  const courses = new CourseService(store, clock, (db, list) => access.permissionViews(db, list));
  const videos = new VideoService(store, clock);
  const admin = await person(tx, 'ADMIN');
  const teacher = await person(tx, 'TEACHER');
  await access.grantEntitlement(
    admin,
    teacher.id,
    { canCreateCourse: true, canPublishCourse: true, activate: true, reason: 'db video test' },
    ctx,
  );
  const course = await courses.create(teacher, { title: 'Video DB course' }, ctx);
  const versionId = course.draftVersionId!;
  const module = await courses.createModule(teacher, course.id, versionId, { title: 'M1' }, ctx);
  return { courses, videos, teacher, course, versionId, module };
}

async function publish(tx: Prisma.TransactionClient, versionId: string) {
  // Publishing arrives with SCRUM-58; set the state directly.
  await tx.courseVersion.update({
    where: { id: versionId },
    data: { status: 'PUBLISHED', publishedAt: new Date(), contentHash: 'b'.repeat(64) },
  });
}

describe('video lessons (rolled back)', () => {
  it('adds, reorders and deletes lessons through PrismaAccessStore, with audit', async () => {
    await inRollback(async (tx) => {
      const { videos, teacher, course, versionId, module } = await setup(tx);
      const add = (title: string) =>
        videos.create(teacher, course.id, versionId, module.id, { title }, ctx);
      const a = await add('A');
      const b = await add('B');
      const c = await add('C');
      expect([a.sequenceOrder, b.sequenceOrder, c.sequenceOrder]).toEqual([1, 2, 3]);
      expect(a.requiredWatchPercent).toBe(100);

      const reordered = await videos.reorder(
        teacher,
        course.id,
        versionId,
        module.id,
        [c.id, a.id, b.id],
        ctx,
      );
      expect(reordered.map((v) => [v.title, v.sequenceOrder])).toEqual([
        ['C', 1],
        ['A', 2],
        ['B', 3],
      ]);

      await videos.remove(teacher, c.id, ctx);
      const rows = await tx.video.findMany({
        where: { moduleId: module.id },
        orderBy: { sequenceOrder: 'asc' },
      });
      expect(rows.map((v) => [v.title, v.sequenceOrder])).toEqual([
        ['A', 1],
        ['B', 2],
      ]);

      const actions = await tx.auditEvent.findMany({
        where: { requestId: ctx.requestId, action: { startsWith: 'video.' } },
        select: { action: true },
      });
      expect(actions.map((e) => e.action).sort()).toEqual([
        'video.created',
        'video.created',
        'video.created',
        'video.deleted',
        'video.reordered',
      ]);
    });
  });

  it('enforces the CHECK and unique constraints', async () => {
    await inRollback(async (tx) => {
      const { teacher, versionId, module } = await setup(tx);
      const base = {
        courseVersionId: versionId,
        moduleId: module.id,
        createdById: teacher.id,
        title: 'Lesson',
      };
      await tx.video.create({ data: { ...base, sequenceOrder: 1 } });
      // Same position twice in one module.
      await expectDbError(tx, () => tx.video.create({ data: { ...base, sequenceOrder: 1 } }));
      // Blank title, order 0, watch percent out of range, zero duration, blank storage key.
      await expectDbError(tx, () =>
        tx.video.create({ data: { ...base, title: '   ', sequenceOrder: 2 } }),
      );
      await expectDbError(tx, () => tx.video.create({ data: { ...base, sequenceOrder: 0 } }));
      await expectDbError(tx, () =>
        tx.video.create({ data: { ...base, sequenceOrder: 2, requiredWatchPercent: 101 } }),
      );
      await expectDbError(tx, () =>
        tx.video.create({ data: { ...base, sequenceOrder: 2, durationSeconds: 0 } }),
      );
      await expectDbError(tx, () =>
        tx.video.create({ data: { ...base, sequenceOrder: 2, storageKey: ' ' } }),
      );
      expect(await tx.video.count({ where: { moduleId: module.id } })).toBe(1);
    });
  });

  it('the module must belong to the same version (composite foreign key)', async () => {
    await inRollback(async (tx) => {
      const { courses, teacher, versionId, module } = await setup(tx);
      const other = await courses.create(teacher, { title: 'Other course' }, ctx);
      await expectDbError(tx, () =>
        tx.video.create({
          data: {
            courseVersionId: other.draftVersionId!,
            moduleId: module.id,
            createdById: teacher.id,
            title: 'Wrong version',
            sequenceOrder: 1,
          },
        }),
      );
      expect(versionId).not.toBe(other.draftVersionId);
    });
  });

  it('video_guard: lessons of a published version cannot be added, changed or deleted', async () => {
    await inRollback(async (tx) => {
      const { videos, teacher, course, versionId, module } = await setup(tx);
      const lesson = await videos.create(
        teacher,
        course.id,
        versionId,
        module.id,
        { title: 'Frozen' },
        ctx,
      );
      await publish(tx, versionId);

      await expectDbError(tx, () =>
        tx.video.update({ where: { id: lesson.id }, data: { title: 'changed' } }),
      );
      await expectDbError(tx, () => tx.video.delete({ where: { id: lesson.id } }));
      await expectDbError(tx, () =>
        tx.video.create({
          data: {
            courseVersionId: versionId,
            moduleId: module.id,
            createdById: teacher.id,
            title: 'Late',
            sequenceOrder: 2,
          },
        }),
      );
      const row = await tx.video.findUniqueOrThrow({ where: { id: lesson.id } });
      expect(row.title).toBe('Frozen');
    });
  });

  it('video_guard: a lesson cannot move to another module', async () => {
    await inRollback(async (tx) => {
      const { courses, videos, teacher, course, versionId, module } = await setup(tx);
      const m2 = await courses.createModule(teacher, course.id, versionId, { title: 'M2' }, ctx);
      const lesson = await videos.create(
        teacher,
        course.id,
        versionId,
        module.id,
        { title: 'Stays' },
        ctx,
      );
      await expectDbError(tx, () =>
        tx.video.update({ where: { id: lesson.id }, data: { moduleId: m2.id } }),
      );
    });
  });

  it('a new draft version copies modules and lessons; the published version is unchanged', async () => {
    await inRollback(async (tx) => {
      const { courses, videos, teacher, course, versionId, module } = await setup(tx);
      await videos.create(
        teacher,
        course.id,
        versionId,
        module.id,
        { title: 'Intro', durationSeconds: 120, storageKey: 'videos/intro.mp4' },
        ctx,
      );
      await videos.create(teacher, course.id, versionId, module.id, { title: 'Rules' }, ctx);
      await publish(tx, versionId);

      const draft = await courses.createDraftVersion(teacher, course.id, ctx);
      expect(draft).toMatchObject({ versionNumber: 2, status: 'DRAFT' });
      expect(draft.modules).toHaveLength(1);
      expect(draft.modules[0]!.videos.map((v) => [v.title, v.sequenceOrder, v.storageKey])).toEqual(
        [
          ['Intro', 1, 'videos/intro.mp4'],
          ['Rules', 2, null],
        ],
      );
      expect(await tx.video.count({ where: { courseVersionId: versionId } })).toBe(2);
      expect(await tx.video.count({ where: { courseVersionId: draft.id } })).toBe(2);

      const again = await courses.createDraftVersion(teacher, course.id, ctx).catch((e) => e);
      expect(again).toMatchObject({ status: 409, code: 'DRAFT_EXISTS' });
    });
  });
});
