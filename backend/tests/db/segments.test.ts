/**
 * SCRUM-61 sensitive video segments against the configured DATABASE_URL. Every test runs inside
 * a transaction that is rolled back. Requires migration 20261212000000_video_segments.
 * Run only on your own database (npm run test:db), never on the shared one.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Prisma } from '../../src/generated/prisma/client.js';
import { AccessService } from '../../src/modules/access/application/accessService.js';
import type { Clock } from '../../src/modules/access/application/ports.js';
import { PrismaAccessStore } from '../../src/modules/access/infrastructure/prismaAccessStore.js';
import type { AuthUser } from '../../src/modules/auth/application/ports.js';
import { CourseService } from '../../src/modules/courses/application/courseService.js';
import { SegmentService } from '../../src/modules/courses/application/segmentService.js';
import { VideoService } from '../../src/modules/courses/application/videoService.js';
import { seedRoles } from '../../src/modules/users/infrastructure/roleRepository.js';
import { toAuthUser } from '../../src/modules/users/infrastructure/prismaUserDirectory.js';
import { createUser } from '../../src/modules/users/infrastructure/userRepository.js';
import type { RoleName } from '../../src/modules/users/domain/roles.js';
import { toHttpError } from '../../src/shared/infrastructure/database/errors.js';
import { disconnectPrisma, getPrisma } from '../../src/shared/infrastructure/database/prisma.js';
import { asClient, expectDbError, inRollback, testIds } from './helpers.js';

const clock: Clock = { now: () => new Date() };
const ctx = { requestId: 'db-test-segments' };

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

/** A Teacher with an entitlement, a draft course, one module and a 300-second lesson. */
async function setup(tx: Prisma.TransactionClient) {
  const store = new PrismaAccessStore(() => asClient(tx));
  const access = new AccessService(store, clock);
  const courses = new CourseService(store, clock, (db, list) => access.permissionViews(db, list));
  const videos = new VideoService(store, clock);
  const segments = new SegmentService(store, clock);
  const admin = await person(tx, 'ADMIN');
  const teacher = await person(tx, 'TEACHER');
  await access.grantEntitlement(
    admin,
    teacher.id,
    { canCreateCourse: true, canPublishCourse: true, activate: true, reason: 'db segment test' },
    ctx,
  );
  const course = await courses.create(teacher, { title: 'Segment DB course' }, ctx);
  const versionId = course.draftVersionId!;
  const module = await courses.createModule(teacher, course.id, versionId, { title: 'M1' }, ctx);
  const video = await videos.create(
    teacher,
    course.id,
    versionId,
    module.id,
    { title: 'Scenario', durationSeconds: 300 },
    ctx,
  );
  return { courses, videos, segments, teacher, course, versionId, video };
}

const row = (videoId: string, createdById: string, start: number, end: number) => ({
  videoId,
  createdById,
  startSeconds: start,
  endSeconds: end,
  warningText: 'Distressing scene',
});

describe('video segments (rolled back)', () => {
  it('create, submit and approve through PrismaAccessStore, with audit', async () => {
    await inRollback(async (tx) => {
      const { segments, teacher, video } = await setup(tx);
      const g = await segments.create(
        teacher,
        video.id,
        { startSeconds: 30, endSeconds: 45, warningText: 'Distressing scene' },
        ctx,
      );
      await segments.submit(teacher, g.id, ctx);
      const approved = await segments.review(teacher, g.id, { decision: 'APPROVE' }, ctx);
      expect(approved).toMatchObject({ status: 'APPROVED', approvedById: teacher.id });
      expect(approved.approvedAt).toBeInstanceOf(Date);
      expect((await segments.approvedForPlayback(video.id)).map((x) => x.id)).toEqual([g.id]);
      const actions = await tx.auditEvent.findMany({
        where: { requestId: ctx.requestId, action: { startsWith: 'video_segment.' } },
        orderBy: { id: 'asc' },
        select: { action: true },
      });
      expect(actions.map((e) => e.action)).toEqual([
        'video_segment.created',
        'video_segment.submitted',
        'video_segment.approved',
      ]);
    });
  });

  it('CHECK constraints: range, blank warning, approval fields', async () => {
    await inRollback(async (tx) => {
      const { teacher, video } = await setup(tx);
      const base = row(video.id, teacher.id, 10, 20);
      await expectDbError(tx, () =>
        tx.videoSegment.create({ data: { ...base, startSeconds: -1 } }),
      );
      await expectDbError(tx, () => tx.videoSegment.create({ data: { ...base, endSeconds: 10 } }));
      await expectDbError(tx, () =>
        tx.videoSegment.create({ data: { ...base, warningText: '  ' } }),
      );
      // APPROVED without approver, and an approver on a DRAFT segment.
      await expectDbError(tx, () =>
        tx.videoSegment.create({ data: { ...base, status: 'APPROVED' } }),
      );
      await expectDbError(tx, () =>
        tx.videoSegment.create({
          data: { ...base, approvedById: teacher.id, approvedAt: new Date() },
        }),
      );
      expect(await tx.videoSegment.count({ where: { videoId: video.id } })).toBe(0);
    });
  });

  it('exclusion constraint: no overlap in one lesson; touching ends are allowed', async () => {
    await inRollback(async (tx) => {
      const { teacher, video } = await setup(tx);
      await tx.videoSegment.create({ data: row(video.id, teacher.id, 30, 60) });
      const err = await expectDbError(tx, () =>
        tx.videoSegment.create({ data: row(video.id, teacher.id, 59, 70) }),
      );
      expect(toHttpError(err)?.status).toBe(409);
      await tx.videoSegment.create({ data: row(video.id, teacher.id, 60, 70) });
      await tx.videoSegment.create({ data: row(video.id, teacher.id, 0, 30) });
      expect(await tx.videoSegment.count({ where: { videoId: video.id } })).toBe(3);
    });
  });

  it('segment_guard: must end within the duration; no change in a published version', async () => {
    await inRollback(async (tx) => {
      const { teacher, versionId, video } = await setup(tx);
      await expectDbError(tx, () =>
        tx.videoSegment.create({ data: row(video.id, teacher.id, 290, 301) }),
      );
      const g = await tx.videoSegment.create({ data: row(video.id, teacher.id, 10, 20) });
      // The lesson cannot be shortened below (or lose) its duration.
      await expectDbError(tx, () =>
        tx.video.update({ where: { id: video.id }, data: { durationSeconds: 15 } }),
      );
      await expectDbError(tx, () =>
        tx.video.update({ where: { id: video.id }, data: { durationSeconds: null } }),
      );

      await tx.courseVersion.update({
        where: { id: versionId },
        data: { status: 'PUBLISHED', publishedAt: new Date(), contentHash: 'c'.repeat(64) },
      });
      await expectDbError(tx, () =>
        tx.videoSegment.update({ where: { id: g.id }, data: { warningText: 'changed' } }),
      );
      await expectDbError(tx, () => tx.videoSegment.delete({ where: { id: g.id } }));
      await expectDbError(tx, () =>
        tx.videoSegment.create({ data: row(video.id, teacher.id, 40, 50) }),
      );
      const kept = await tx.videoSegment.findUniqueOrThrow({ where: { id: g.id } });
      expect(kept.warningText).toBe('Distressing scene');
    });
  });

  it('deleting a draft lesson deletes its segments (cascade)', async () => {
    await inRollback(async (tx) => {
      const { videos, teacher, video } = await setup(tx);
      await tx.videoSegment.create({ data: row(video.id, teacher.id, 10, 20) });
      await videos.remove(teacher, video.id, ctx);
      expect(await tx.videoSegment.count({ where: { videoId: video.id } })).toBe(0);
    });
  });

  it('a new draft version copies segments with their review state', async () => {
    await inRollback(async (tx) => {
      const { courses, segments, teacher, course, versionId, video } = await setup(tx);
      const g = await segments.create(
        teacher,
        video.id,
        { startSeconds: 10, endSeconds: 20, warningText: 'Distressing scene' },
        ctx,
      );
      await segments.review(teacher, g.id, { decision: 'APPROVE' }, ctx);
      await tx.courseVersion.update({
        where: { id: versionId },
        data: { status: 'PUBLISHED', publishedAt: new Date(), contentHash: 'd'.repeat(64) },
      });
      const draft = await courses.createDraftVersion(teacher, course.id, ctx);
      const copy = draft.modules[0]!.videos[0]!;
      const copied = await tx.videoSegment.findMany({ where: { videoId: copy.id } });
      expect(copied).toHaveLength(1);
      expect(copied[0]).toMatchObject({
        startSeconds: 10,
        endSeconds: 20,
        status: 'APPROVED',
        approvedById: teacher.id,
      });
    });
  });
});
