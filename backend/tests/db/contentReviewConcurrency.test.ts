/**
 * Concurrency regression for SCRUM-57 (committed transactions): a Teacher approving a
 * submitted video while its content is being edited must never leave an APPROVED video whose
 * content differs from the reviewed revision. Either the approval commits first (the edit then
 * returns the video to DRAFT, revision 2) or the edit is refused because the video is waiting
 * for review (it stays APPROVED with the reviewed content).
 *
 * Phase 2 rows can never be deleted, so this suite COMMITS data and runs only against a
 * database explicitly marked "test" (as CI does) — never against shared data.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { AccessService } from '../../src/modules/access/application/accessService.js';
import { systemClock } from '../../src/modules/access/application/ports.js';
import { PrismaAccessStore } from '../../src/modules/access/infrastructure/prismaAccessStore.js';
import type { AuthUser } from '../../src/modules/auth/application/ports.js';
import { ContentReviewService } from '../../src/modules/contentReview/application/contentReviewService.js';
import { PrismaContentReviewStore } from '../../src/modules/contentReview/infrastructure/prismaContentReviewStore.js';
import { CourseService } from '../../src/modules/courses/application/courseService.js';
import { VideoService } from '../../src/modules/courses/application/videoService.js';
import type { RoleName } from '../../src/modules/users/domain/roles.js';
import { seedRoles } from '../../src/modules/users/infrastructure/roleRepository.js';
import { toAuthUser } from '../../src/modules/users/infrastructure/prismaUserDirectory.js';
import { createUser } from '../../src/modules/users/infrastructure/userRepository.js';
import { readDeploymentEnvironment } from '../../src/shared/infrastructure/database/deploymentEnvironment.js';
import { disconnectPrisma, getPrisma } from '../../src/shared/infrastructure/database/prisma.js';
import { testIds } from './helpers.js';

const marker = await readDeploymentEnvironment(getPrisma());
const ctx = { requestId: 'db-content-review-race' };
const ITERATIONS = 10;

afterAll(async () => {
  await disconnectPrisma();
});

async function person(role: RoleName): Promise<AuthUser> {
  const ids = testIds();
  return toAuthUser(
    await createUser(getPrisma(), {
      email: ids.email,
      fullName: `${role} review race test`,
      userType: 'STAFF',
      roleName: role,
    }),
  );
}

describe.runIf(marker === 'test')('approval vs concurrent content edit (committed)', () => {
  const store = new PrismaAccessStore(getPrisma);
  const access = new AccessService(store, systemClock);
  const courses = new CourseService(store, systemClock, (db, list) =>
    access.permissionViews(db, list),
  );
  const videos = new VideoService(store, systemClock);
  const reviews = new ContentReviewService(
    new PrismaContentReviewStore(getPrisma, store),
    systemClock,
  );

  it('never stores an approval for content the Teacher did not review', async () => {
    await seedRoles(getPrisma());
    const admin = await person('ADMIN');
    const outcomes = { approvedThenEdited: 0, editRefused: 0 };
    for (let i = 0; i < ITERATIONS; i++) {
      const teacher = await person('TEACHER');
      const creator = await person('COURSE_CREATOR');
      await access.grantEntitlement(
        admin,
        teacher.id,
        { canCreateCourse: true, canPublishCourse: false, activate: true, reason: 'race test' },
        ctx,
      );
      const course = await courses.create(teacher, { title: 'Review race' }, ctx);
      const versionId = course.draftVersionId!;
      const m = await courses.createModule(teacher, course.id, versionId, { title: 'M' }, ctx);
      const video = await videos.create(
        teacher,
        course.id,
        versionId,
        m.id,
        { title: 'Original' },
        ctx,
      );
      await access.grantPermission(
        teacher,
        course.id,
        creator.id,
        {
          scopeType: 'ENTIRE_COURSE',
          canView: true,
          canEditVideos: true,
          canEditQuizzes: false,
          canSubmit: true,
        },
        ctx,
      );
      await reviews.submit(creator, video.id, 1, ctx);

      const [approve, edit] = await Promise.allSettled([
        reviews.review(teacher, video.id, { revision: 1, decision: 'APPROVE' }, ctx),
        videos.update(creator, video.id, { title: 'Changed during review' }, ctx),
      ]);
      expect(approve.status).toBe('fulfilled'); // the approval itself never fails here

      const [row, review] = await Promise.all([
        getPrisma().video.findUniqueOrThrow({ where: { id: video.id } }),
        getPrisma().videoReview.findUniqueOrThrow({ where: { videoId: video.id } }),
      ]);
      if (review.state === 'APPROVED') {
        // Approved ⇒ exactly the reviewed content.
        expect(review).toMatchObject({ revision: 1, approvedRevision: 1 });
        expect(row.title).toBe('Original');
        expect(edit.status).toBe('rejected');
        outcomes.editRefused += 1;
      } else {
        expect(review).toMatchObject({ state: 'DRAFT', revision: 2, approvedRevision: null });
        expect(row.title).toBe('Changed during review');
        expect(edit.status).toBe('fulfilled');
        outcomes.approvedThenEdited += 1;
      }
    }
    expect(outcomes.approvedThenEdited + outcomes.editRefused).toBe(ITERATIONS);
  }, 120_000);
});
