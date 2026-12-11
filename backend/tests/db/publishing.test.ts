/**
 * SCRUM-58 publishing against the configured DATABASE_URL. Every test runs inside a transaction
 * that is rolled back. Requires migrations up to 20261212000000_video_segments.
 * Run only on your own database (npm run test:db), never on the shared one.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Prisma } from '../../src/generated/prisma/client.js';
import { AccessService } from '../../src/modules/access/application/accessService.js';
import type { Clock } from '../../src/modules/access/application/ports.js';
import { PrismaAccessStore } from '../../src/modules/access/infrastructure/prismaAccessStore.js';
import type { AuthUser } from '../../src/modules/auth/application/ports.js';
import { CourseService } from '../../src/modules/courses/application/courseService.js';
import { PublishService } from '../../src/modules/courses/application/publishService.js';
import { VideoService } from '../../src/modules/courses/application/videoService.js';
import { seedRoles } from '../../src/modules/users/infrastructure/roleRepository.js';
import { toAuthUser } from '../../src/modules/users/infrastructure/prismaUserDirectory.js';
import { createUser } from '../../src/modules/users/infrastructure/userRepository.js';
import type { RoleName } from '../../src/modules/users/domain/roles.js';
import { disconnectPrisma, getPrisma } from '../../src/shared/infrastructure/database/prisma.js';
import { asClient, expectDbError, inRollback, testIds } from './helpers.js';

const clock: Clock = { now: () => new Date() };
const ctx = { requestId: 'db-test-publishing' };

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

/** A Teacher allowed to publish, with a draft course holding one complete lesson. */
async function setup(tx: Prisma.TransactionClient) {
  const store = new PrismaAccessStore(() => asClient(tx));
  const access = new AccessService(store, clock);
  const courses = new CourseService(store, clock, (db, list) => access.permissionViews(db, list));
  const videos = new VideoService(store, clock);
  const publishing = new PublishService(store, clock);
  const admin = await person(tx, 'ADMIN');
  const teacher = await person(tx, 'TEACHER');
  await access.grantEntitlement(
    admin,
    teacher.id,
    { canCreateCourse: true, canPublishCourse: true, activate: true, reason: 'db publish test' },
    ctx,
  );
  const course = await courses.create(teacher, { title: 'Publish DB course' }, ctx);
  const versionId = course.draftVersionId!;
  const m = await courses.createModule(teacher, course.id, versionId, { title: 'M1' }, ctx);
  const video = await videos.create(
    teacher,
    course.id,
    versionId,
    m.id,
    { title: 'Intro', durationSeconds: 120, storageKey: 'videos/intro.mp4' },
    ctx,
  );
  return { courses, videos, publishing, teacher, courseId: course.id, versionId, video };
}

describe('publishing (rolled back)', () => {
  it('publishes through PrismaAccessStore: frozen version, published course, audit', async () => {
    await inRollback(async (tx) => {
      const { publishing, teacher, courseId, versionId, video } = await setup(tx);
      const published = await publishing.publish(teacher, courseId, versionId, ctx);
      expect(published.contentHash).toMatch(/^[0-9a-f]{64}$/);

      const row = await tx.courseVersion.findUniqueOrThrow({ where: { id: versionId } });
      expect(row).toMatchObject({ status: 'PUBLISHED', contentHash: published.contentHash });
      expect(row.publishedAt).toBeInstanceOf(Date);
      expect((await tx.course.findUniqueOrThrow({ where: { id: courseId } })).status).toBe(
        'PUBLISHED',
      );
      expect(
        await tx.auditEvent.count({
          where: { requestId: ctx.requestId, action: 'course_version.published' },
        }),
      ).toBe(1);

      // The database freezes the published version and its content.
      await expectDbError(tx, () =>
        tx.courseVersion.update({ where: { id: versionId }, data: { title: 'changed' } }),
      );
      await expectDbError(tx, () =>
        tx.video.update({ where: { id: video.id }, data: { title: 'changed' } }),
      );
    });
  });

  it('publishing version 2 archives version 1, which keeps its hash', async () => {
    await inRollback(async (tx) => {
      const { courses, videos, publishing, teacher, courseId, versionId } = await setup(tx);
      const first = await publishing.publish(teacher, courseId, versionId, ctx);
      const draft = await courses.createDraftVersion(teacher, courseId, ctx);
      await videos.update(teacher, draft.modules[0]!.videos[0]!.id, { title: 'Intro v2' }, ctx);
      const second = await publishing.publish(teacher, courseId, draft.id, ctx);
      expect(second.archivedVersionId).toBe(versionId);

      const rows = await tx.courseVersion.findMany({
        where: { courseId },
        orderBy: { versionNumber: 'asc' },
      });
      expect(rows.map((r) => [r.versionNumber, r.status])).toEqual([
        [1, 'ARCHIVED'],
        [2, 'PUBLISHED'],
      ]);
      expect(rows[0]!.contentHash).toBe(first.contentHash);
      expect(rows[1]!.contentHash).not.toBe(first.contentHash);
    });
  });

  it('a blocked version stays a draft', async () => {
    await inRollback(async (tx) => {
      const { videos, publishing, teacher, courseId, versionId, video } = await setup(tx);
      await videos.update(teacher, video.id, { storageKey: null }, ctx);
      const err = await publishing.publish(teacher, courseId, versionId, ctx).catch((e) => e);
      expect(err).toMatchObject({ status: 422, code: 'PUBLISH_BLOCKED' });
      const row = await tx.courseVersion.findUniqueOrThrow({ where: { id: versionId } });
      expect(row.status).toBe('DRAFT');
    });
  });
});
