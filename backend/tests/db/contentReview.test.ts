/**
 * SCRUM-57 content review against PostgreSQL: the Prisma adapter end to end (with the real
 * SCRUM-17 VideoService), and the schema rules (review row per video, revision bump and edit
 * lock on content changes, valid transitions only, immutable after publishing, append-only
 * history). Every test runs in a transaction that is rolled back.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Prisma } from '../../src/generated/prisma/client.js';
import { AccessService } from '../../src/modules/access/application/accessService.js';
import type { Clock } from '../../src/modules/access/application/ports.js';
import { PrismaAccessStore } from '../../src/modules/access/infrastructure/prismaAccessStore.js';
import type { AuthUser } from '../../src/modules/auth/application/ports.js';
import {
  ContentReviewService,
  reviewBlockersOf,
} from '../../src/modules/contentReview/application/contentReviewService.js';
import { PrismaContentReviewStore } from '../../src/modules/contentReview/infrastructure/prismaContentReviewStore.js';
import { CourseService } from '../../src/modules/courses/application/courseService.js';
import { VideoService } from '../../src/modules/courses/application/videoService.js';
import type { RoleName } from '../../src/modules/users/domain/roles.js';
import { seedRoles } from '../../src/modules/users/infrastructure/roleRepository.js';
import { toAuthUser } from '../../src/modules/users/infrastructure/prismaUserDirectory.js';
import { createUser } from '../../src/modules/users/infrastructure/userRepository.js';
import { toHttpError } from '../../src/shared/infrastructure/database/errors.js';
import { disconnectPrisma, getPrisma } from '../../src/shared/infrastructure/database/prisma.js';
import { asClient, expectDbError, inRollback, testIds } from './helpers.js';

const clock: Clock = { now: () => new Date() };
const ctx = { requestId: 'db-test-content-review' };

beforeAll(async () => {
  await seedRoles(getPrisma());
});
afterAll(async () => {
  await disconnectPrisma();
});

async function person(tx: Prisma.TransactionClient, role: RoleName): Promise<AuthUser> {
  const ids = testIds();
  return toAuthUser(
    await createUser(tx, {
      email: ids.email,
      fullName: `${role} test`,
      userType: 'STAFF',
      roleName: role,
    }),
  );
}

/** Entitled Teacher, course, module, one video, and a delegate on that module. */
async function setup(tx: Prisma.TransactionClient) {
  const store = new PrismaAccessStore(() => asClient(tx));
  const access = new AccessService(store, clock);
  const courses = new CourseService(store, clock, (db, list) => access.permissionViews(db, list));
  const videos = new VideoService(store, clock);
  const reviewStore = new PrismaContentReviewStore(() => asClient(tx), store);
  const reviews = new ContentReviewService(reviewStore, clock);
  const admin = await person(tx, 'ADMIN');
  const teacher = await person(tx, 'TEACHER');
  const creator = await person(tx, 'COURSE_CREATOR');
  await access.grantEntitlement(
    admin,
    teacher.id,
    { canCreateCourse: true, canPublishCourse: true, activate: true, reason: 'db test grant' },
    ctx,
  );
  const course = await courses.create(teacher, { title: 'Review course' }, ctx);
  const versionId = course.draftVersionId!;
  const m = await courses.createModule(teacher, course.id, versionId, { title: 'M1' }, ctx);
  const video = await videos.create(
    teacher,
    course.id,
    versionId,
    m.id,
    { title: 'Lesson', durationSeconds: 60 },
    ctx,
  );
  await access.grantPermission(
    teacher,
    course.id,
    creator.id,
    {
      scopeType: 'SELECTED_MODULES',
      courseVersionId: versionId,
      moduleIds: [m.id],
      canView: true,
      canEditVideos: true,
      canEditQuizzes: false,
      canSubmit: true,
    },
    ctx,
  );
  return {
    access,
    courses,
    videos,
    reviews,
    reviewStore,
    teacher,
    creator,
    course,
    versionId,
    moduleId: m.id,
    video,
  };
}

describe('content review through the use cases (rolled back)', () => {
  it('submit, request changes, edit, resubmit, approve; history, audit and publish check', async () => {
    await inRollback(async (tx) => {
      const { videos, reviews, reviewStore, teacher, creator, course, versionId, video } =
        await setup(tx);
      expect(await tx.videoReview.findUnique({ where: { videoId: video.id } })).toMatchObject({
        state: 'DRAFT',
        revision: 1,
      });

      await reviews.submit(creator, video.id, 1, ctx);
      // The database refuses an edit while the video waits for review.
      const locked = await expectDbError(tx, () =>
        videos.update(creator, video.id, { title: 'Sneaky change' }, ctx),
      );
      expect(String(locked)).toContain('waiting for review');
      expect(toHttpError(locked)?.status).toBe(409);

      const queue = await reviews.courseQueue(teacher, course.id, {
        states: ['SUBMITTED'],
        limit: 10,
      });
      expect(queue.data.map((r) => r.videoId)).toEqual([video.id]);

      const changes = await reviews.review(
        teacher,
        video.id,
        { revision: 1, decision: 'REQUEST_CHANGES', comment: 'Shorter please' },
        ctx,
      );
      expect(changes.state).toBe('CHANGES_REQUESTED');
      await videos.update(creator, video.id, { durationSeconds: 45 }, ctx);
      expect((await reviews.videoReviews(creator, video.id)).review).toMatchObject({
        state: 'DRAFT',
        revision: 2,
      });
      await reviews.submit(creator, video.id, 2, ctx);
      const approved = await reviews.review(
        teacher,
        video.id,
        { revision: 2, decision: 'APPROVE' },
        ctx,
      );
      expect(approved).toMatchObject({ state: 'APPROVED', approvedRevision: 2 });

      const detail = await reviews.videoReviews(teacher, video.id);
      expect(detail.history.map((h) => [h.action, h.revision])).toEqual([
        ['SUBMITTED', 1],
        ['CHANGES_REQUESTED', 1],
        ['SUBMITTED', 2],
        ['APPROVED', 2],
      ]);
      const mine = await reviews.mySubmissions(creator, { states: ['APPROVED'], limit: 10 });
      expect(mine.data).toHaveLength(1);

      const audit = await tx.auditEvent.findMany({
        where: { requestId: ctx.requestId, targetId: video.id, action: { startsWith: 'content.' } },
        orderBy: { id: 'asc' },
        select: { action: true },
      });
      expect(audit.map((a) => a.action)).toEqual([
        'content.submitted',
        'content.changes_requested',
        'content.submitted',
        'content.approved',
      ]);

      const vids = await tx.video.findMany({ where: { courseVersionId: versionId } });
      const rows = await reviewStore.read.listVersionReviews([versionId]);
      expect(reviewBlockersOf(vids, rows, 'TEACHER')).toEqual([]);
      // Reordering is not a content change; editing is.
      await videos.update(teacher, video.id, { title: 'Lesson (edited by owner)' }, ctx);
      expect(
        reviewBlockersOf(vids, await reviewStore.read.listVersionReviews([versionId]), 'TEACHER'),
      ).toHaveLength(1);
    });
  });

  it('wrong roles: a delegate cannot review; another Teacher gets 404', async () => {
    await inRollback(async (tx) => {
      const { reviews, creator, video } = await setup(tx);
      await reviews.submit(creator, video.id, 1, ctx);
      await expect(
        reviews.review(creator, video.id, { revision: 1, decision: 'APPROVE' }, ctx),
      ).rejects.toMatchObject({ status: 403 });
      const other = await person(tx, 'TEACHER');
      await expect(
        reviews.review(other, video.id, { revision: 1, decision: 'APPROVE' }, ctx),
      ).rejects.toMatchObject({ status: 404 });
    });
  });
});

describe('content review schema rules (rolled back)', () => {
  it('only valid transitions; approvals match the revision; revisions move one step', async () => {
    await inRollback(async (tx) => {
      const { video } = await setup(tx);
      const where = { videoId: video.id };
      for (const data of [
        { state: 'CHANGES_REQUESTED' as const },
        { state: 'APPROVED' as const, approvedRevision: 2 },
        { revision: 3 },
        { revision: 0 },
        { state: 'SUBMITTED' as const, submittedRevision: 7 },
      ]) {
        await expectDbError(tx, () => tx.videoReview.update({ where, data }));
      }
      await tx.videoReview.update({ where, data: { state: 'SUBMITTED', submittedRevision: 1 } });
      await expectDbError(tx, () => tx.videoReview.update({ where, data: { state: 'DRAFT' } }));
      await tx.videoReview.update({ where, data: { state: 'APPROVED', approvedRevision: 1 } });
      await expectDbError(tx, () =>
        tx.videoReview.update({ where, data: { state: 'SUBMITTED', approvedRevision: null } }),
      );
    });
  });

  it('a content edit bumps the revision; reordering does not; deleting a draft video removes its review', async () => {
    await inRollback(async (tx) => {
      const { video } = await setup(tx);
      await tx.video.update({ where: { id: video.id }, data: { sequenceOrder: 5 } });
      expect((await tx.videoReview.findUnique({ where: { videoId: video.id } }))!.revision).toBe(1);
      await tx.video.update({ where: { id: video.id }, data: { storageKey: 'videos/a.mp4' } });
      expect((await tx.videoReview.findUnique({ where: { videoId: video.id } }))!.revision).toBe(2);
      await tx.video.delete({ where: { id: video.id } });
      expect(await tx.videoReview.count({ where: { videoId: video.id } })).toBe(0);
    });
  });

  it('history is append-only; requesting changes needs a comment', async () => {
    await inRollback(async (tx) => {
      const { teacher, course, versionId, video } = await setup(tx);
      const base = {
        videoId: video.id,
        courseId: course.id,
        courseVersionId: versionId,
        revision: 1,
        actorId: teacher.id,
      };
      await expectDbError(tx, () =>
        tx.contentReviewEvent.create({ data: { ...base, action: 'CHANGES_REQUESTED' } }),
      );
      await expectDbError(tx, () =>
        tx.contentReviewEvent.create({ data: { ...base, action: 'APPROVED', comment: '   ' } }),
      );
      const e = await tx.contentReviewEvent.create({ data: { ...base, action: 'APPROVED' } });
      await expectDbError(tx, () =>
        tx.contentReviewEvent.update({ where: { id: e.id }, data: { comment: 'later' } }),
      );
      await expectDbError(tx, () => tx.contentReviewEvent.delete({ where: { id: e.id } }));
    });
  });

  it('reviews of a published version are immutable', async () => {
    await inRollback(async (tx) => {
      const { reviews, teacher, video, versionId } = await setup(tx);
      await tx.$executeRaw`
        UPDATE "course_version" SET status = 'PUBLISHED', published_at = now(),
          content_hash = ${'c'.repeat(64)} WHERE id = ${versionId}::uuid`;
      await expectDbError(tx, () =>
        tx.videoReview.update({
          where: { videoId: video.id },
          data: { state: 'APPROVED', approvedRevision: 1 },
        }),
      );
      await expect(reviews.submit(teacher, video.id, 1, ctx)).rejects.toMatchObject({
        status: 409,
        code: 'VERSION_NOT_EDITABLE',
      });
    });
  });
});
