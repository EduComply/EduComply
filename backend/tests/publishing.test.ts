/**
 * SCRUM-58 course publishing: use cases with the in-memory AccessStore (MOCK of PostgreSQL with
 * the same invariants). HTTP: tests/publishingHttp.test.ts; database: tests/db/publishing.test.ts.
 */
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { AccessService } from '../src/modules/access/application/accessService.js';
import type { AccessError } from '../src/modules/access/application/errors.js';
import type { Clock } from '../src/modules/access/application/ports.js';
import type { AuthUser } from '../src/modules/auth/application/ports.js';
import { CourseService } from '../src/modules/courses/application/courseService.js';
import { PublishService } from '../src/modules/courses/application/publishService.js';
import { SegmentService } from '../src/modules/courses/application/segmentService.js';
import { VideoService } from '../src/modules/courses/application/videoService.js';
import type { StoredRoleName } from '../src/modules/users/domain/roles.js';
import { MemoryAccess } from './support/memoryAccess.js';

const clock: Clock = { now: () => new Date('2026-12-12T10:00:00.000Z') };
const ctx = { requestId: 'req-publish' };
const flags = { canView: true, canEditVideos: true, canEditQuizzes: false, canSubmit: true };

let users: Map<string, AuthUser>;
let store: MemoryAccess;
let access: AccessService;
let courses: CourseService;
let videos: VideoService;
let segments: SegmentService;
let publishing: PublishService;
let admin: AuthUser;
let teacher: AuthUser;
let teacher2: AuthUser;
let creator: AuthUser;

function user(role: StoredRoleName, name: string): AuthUser {
  const u: AuthUser = {
    id: randomUUID(),
    email: `${name}@uni.test`,
    fullName: name,
    role,
    userType: 'STAFF',
    department: null,
    institutionalId: null,
    isActive: true,
    lastLoginAt: null,
    createdAt: clock.now(),
    updatedAt: clock.now(),
  };
  users.set(u.id, u);
  return u;
}

const code = (p: Promise<unknown>) =>
  p.then(
    () => 'OK',
    (e: { status?: number; code?: string }) => `${e.status} ${e.code}`,
  );

async function entitle(holder: AuthUser, canPublishCourse = true) {
  await access.grantEntitlement(
    admin,
    holder.id,
    { canCreateCourse: true, canPublishCourse, activate: true, reason: 'plan' },
    ctx,
  );
}

beforeEach(async () => {
  users = new Map();
  store = new MemoryAccess(users);
  access = new AccessService(store, clock);
  courses = new CourseService(store, clock, (db, list) => access.permissionViews(db, list));
  videos = new VideoService(store, clock);
  segments = new SegmentService(store, clock);
  publishing = new PublishService(store, clock);
  admin = user('ADMIN', 'admin');
  teacher = user('TEACHER', 'teacher');
  teacher2 = user('TEACHER', 'teacher2');
  creator = user('COURSE_CREATOR', 'creator');
  await entitle(teacher);
  await entitle(teacher2);
});

/** A draft course with one module and one complete lesson: ready to publish. */
async function readyCourse(owner: AuthUser = teacher) {
  const course = await courses.create(owner, { title: 'Respect at Work' }, ctx);
  const versionId = course.draftVersionId!;
  const m = await courses.createModule(owner, course.id, versionId, { title: 'M1' }, ctx);
  const v = await videos.create(
    owner,
    course.id,
    versionId,
    m.id,
    { title: 'Intro', durationSeconds: 120, storageKey: 'videos/intro.mp4' },
    ctx,
  );
  return { courseId: course.id, versionId, moduleId: m.id, videoId: v.id };
}

describe('publishing a ready draft', () => {
  it('freezes the version with a content hash, publishes the course and audits', async () => {
    const { courseId, versionId } = await readyCourse();
    expect(await publishing.check(teacher, courseId, versionId)).toEqual({
      ready: true,
      blockers: [],
    });
    const published = await publishing.publish(teacher, courseId, versionId, ctx);
    expect(published).toMatchObject({
      id: versionId,
      status: 'PUBLISHED',
      publishedAt: clock.now(),
      archivedVersionId: null,
    });
    expect(published.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(store.state.courses.find((c) => c.id === courseId)!.status).toBe('PUBLISHED');
    const event = store.state.audit.find((e) => e.action === 'course_version.published');
    expect(event).toMatchObject({ targetId: versionId, actorId: teacher.id });
    expect(event?.metadata).toMatchObject({
      contentHash: published.contentHash,
      modules: 1,
      videos: 1,
    });
  });

  it('the published version cannot change or be published again', async () => {
    const { courseId, versionId, moduleId, videoId } = await readyCourse();
    await publishing.publish(teacher, courseId, versionId, ctx);
    expect(await code(publishing.publish(teacher, courseId, versionId, ctx))).toBe(
      '409 VERSION_NOT_EDITABLE',
    );
    expect(await code(videos.update(teacher, videoId, { title: 'Changed' }, ctx))).toBe(
      '409 VERSION_NOT_EDITABLE',
    );
    expect(
      await code(videos.create(teacher, courseId, versionId, moduleId, { title: 'New' }, ctx)),
    ).toBe('409 VERSION_NOT_EDITABLE');
  });

  it('publishing version 2 archives version 1', async () => {
    const { courseId, versionId: v1 } = await readyCourse();
    const first = await publishing.publish(teacher, courseId, v1, ctx);
    const draft = await courses.createDraftVersion(teacher, courseId, ctx);
    const lesson = draft.modules[0]!.videos[0]!;
    await videos.update(teacher, lesson.id, { title: 'Intro (updated)' }, ctx);

    const second = await publishing.publish(teacher, courseId, draft.id, ctx);
    expect(second).toMatchObject({ status: 'PUBLISHED', archivedVersionId: v1, versionNumber: 2 });
    expect(second.contentHash).not.toBe(first.contentHash);
    const versions = await courses.listVersions(teacher, courseId);
    expect(versions.map((v) => [v.versionNumber, v.status])).toEqual([
      [1, 'ARCHIVED'],
      [2, 'PUBLISHED'],
    ]);
    // The archived version keeps its hash and publish time.
    expect(versions[0]).toMatchObject({ contentHash: first.contentHash });
  });
});

describe('blocked publishing (422 PUBLISH_BLOCKED, every blocker listed)', () => {
  it('no modules', async () => {
    const course = await courses.create(teacher, { title: 'Empty' }, ctx);
    const check = await publishing.check(teacher, course.id, course.draftVersionId!);
    expect(check.ready).toBe(false);
    expect(check.blockers.map((b) => b.code)).toEqual(['NO_MODULES']);
    expect(await code(publishing.publish(teacher, course.id, course.draftVersionId!, ctx))).toBe(
      '422 PUBLISH_BLOCKED',
    );
  });

  it('empty module, missing video and duration, unapproved segment', async () => {
    const { courseId, versionId, moduleId, videoId } = await readyCourse();
    await courses.createModule(teacher, courseId, versionId, { title: 'Empty module' }, ctx);
    await videos.create(teacher, courseId, versionId, moduleId, { title: 'No video yet' }, ctx);
    await segments.create(
      teacher,
      videoId,
      { startSeconds: 10, endSeconds: 20, warningText: 'Distressing scene' },
      ctx,
    );

    const check = await publishing.check(teacher, courseId, versionId);
    expect(check.blockers.map((b) => b.code).sort()).toEqual([
      'DURATION_MISSING',
      'EMPTY_MODULE',
      'SEGMENT_NOT_APPROVED',
      'VIDEO_MISSING',
    ]);

    const err = (await publishing
      .publish(teacher, courseId, versionId, ctx)
      .catch((e: unknown) => e)) as AccessError;
    expect(err).toMatchObject({ status: 422, code: 'PUBLISH_BLOCKED' });
    expect(err.errors).toHaveLength(4);
    expect(err.errors!.map((e) => e.message.split(':')[0]).sort()).toEqual([
      'DURATION_MISSING',
      'EMPTY_MODULE',
      'SEGMENT_NOT_APPROVED',
      'VIDEO_MISSING',
    ]);
    // Nothing changed.
    expect(store.state.versions.find((v) => v.id === versionId)!.status).toBe('DRAFT');
    expect(store.state.audit.some((e) => e.action === 'course_version.published')).toBe(false);
  });

  it('an approved segment does not block', async () => {
    const { courseId, versionId, videoId } = await readyCourse();
    const g = await segments.create(
      teacher,
      videoId,
      { startSeconds: 10, endSeconds: 20, warningText: 'Distressing scene' },
      ctx,
    );
    await segments.review(teacher, g.id, { decision: 'APPROVE' }, ctx);
    expect(await code(publishing.publish(teacher, courseId, versionId, ctx))).toBe('OK');
  });
});

describe('who may publish (course.publish)', () => {
  it('owner without publishing in the entitlement: 403 ENTITLEMENT_REQUIRED, audited', async () => {
    const t3 = user('TEACHER', 'teacher3');
    await entitle(t3, false);
    const { courseId, versionId } = await readyCourse(t3);
    expect(await code(publishing.publish(t3, courseId, versionId, ctx))).toBe(
      '403 ENTITLEMENT_REQUIRED',
    );
    expect(
      store.state.audit.some(
        (e) => e.action === 'authz.denied' && e.metadata?.attempted === 'course.publish',
      ),
    ).toBe(true);
  });

  it('a delegate cannot publish or see the publish check; another Teacher gets 404', async () => {
    const { courseId, versionId } = await readyCourse();
    await access.grantPermission(
      teacher,
      courseId,
      creator.id,
      { ...flags, scopeType: 'ENTIRE_COURSE' },
      ctx,
    );
    expect(await code(publishing.publish(creator, courseId, versionId, ctx))).toBe('403 FORBIDDEN');
    expect(await code(publishing.check(creator, courseId, versionId))).toBe('403 FORBIDDEN');
    expect(await code(publishing.publish(teacher2, courseId, versionId, ctx))).toBe(
      '404 NOT_FOUND',
    );
  });

  it('an archived course cannot publish', async () => {
    const { courseId, versionId } = await readyCourse();
    await courses.archive(teacher, courseId, 'course retired', ctx);
    expect(await code(publishing.publish(teacher, courseId, versionId, ctx))).toBe('403 FORBIDDEN');
  });

  it('an Independent Course Creator publishes their own course', async () => {
    const indie = user('COURSE_CREATOR', 'indie');
    await entitle(indie);
    const { courseId, versionId } = await readyCourse(indie);
    expect(await code(publishing.publish(indie, courseId, versionId, ctx))).toBe('OK');
  });
});
