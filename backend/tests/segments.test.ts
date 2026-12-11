/**
 * SCRUM-61 sensitive video segments: use cases with the in-memory AccessStore (MOCK of
 * PostgreSQL with the same invariants). HTTP mapping: tests/segmentsHttp.test.ts; database
 * rules: tests/db/segments.test.ts.
 */
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { AccessService } from '../src/modules/access/application/accessService.js';
import type { Clock } from '../src/modules/access/application/ports.js';
import type { AuthUser } from '../src/modules/auth/application/ports.js';
import { CourseService } from '../src/modules/courses/application/courseService.js';
import { SegmentService } from '../src/modules/courses/application/segmentService.js';
import { VideoService } from '../src/modules/courses/application/videoService.js';
import type { StoredRoleName } from '../src/modules/users/domain/roles.js';
import { MemoryAccess } from './support/memoryAccess.js';

const clock: Clock = { now: () => new Date('2026-12-12T10:00:00.000Z') };
const ctx = { requestId: 'req-segments' };
const flags = { canView: true, canEditVideos: true, canEditQuizzes: false, canSubmit: true };

let users: Map<string, AuthUser>;
let store: MemoryAccess;
let access: AccessService;
let courses: CourseService;
let videos: VideoService;
let segments: SegmentService;
let admin: AuthUser;
let teacher: AuthUser;
let teacher2: AuthUser;
let creator: AuthUser;
let learner: AuthUser;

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

const warn = (startSeconds: number, endSeconds: number, warningText = 'Distressing scene') => ({
  startSeconds,
  endSeconds,
  warningText,
});

beforeEach(async () => {
  users = new Map();
  store = new MemoryAccess(users);
  access = new AccessService(store, clock);
  courses = new CourseService(store, clock, (db, list) => access.permissionViews(db, list));
  videos = new VideoService(store, clock);
  segments = new SegmentService(store, clock);
  admin = user('ADMIN', 'admin');
  teacher = user('TEACHER', 'teacher');
  teacher2 = user('TEACHER', 'teacher2');
  creator = user('COURSE_CREATOR', 'creator');
  learner = user('LEARNER', 'learner');
  for (const holder of [teacher, teacher2]) {
    await access.grantEntitlement(
      admin,
      holder.id,
      { canCreateCourse: true, canPublishCourse: true, activate: true, reason: 'plan' },
      ctx,
    );
  }
});

/** Teacher's draft course with two modules and one 300-second lesson in each. */
async function setup() {
  const course = await courses.create(teacher, { title: 'Respect at Work' }, ctx);
  const versionId = course.draftVersionId!;
  const m1 = await courses.createModule(teacher, course.id, versionId, { title: 'M1' }, ctx);
  const m2 = await courses.createModule(teacher, course.id, versionId, { title: 'M2' }, ctx);
  const v1 = await videos.create(
    teacher,
    course.id,
    versionId,
    m1.id,
    { title: 'Scenario', durationSeconds: 300 },
    ctx,
  );
  const v2 = await videos.create(
    teacher,
    course.id,
    versionId,
    m2.id,
    { title: 'Other', durationSeconds: 300 },
    ctx,
  );
  return { courseId: course.id, versionId, m1, m2, v1, v2 };
}

function publish(versionId: string) {
  const row = store.state.versions.find((v) => v.id === versionId)!;
  Object.assign(row, {
    status: 'PUBLISHED',
    publishedAt: clock.now(),
    contentHash: 'x'.repeat(64),
  });
}

describe('creating segments: validation', () => {
  it('creates a DRAFT segment, audited', async () => {
    const { v1 } = await setup();
    const g = await segments.create(teacher, v1.id, warn(30, 45), ctx);
    expect(g).toMatchObject({
      videoId: v1.id,
      startSeconds: 30,
      endSeconds: 45,
      status: 'DRAFT',
      createdById: teacher.id,
      approvedById: null,
      approvedAt: null,
    });
    const event = store.state.audit.find((e) => e.action === 'video_segment.created');
    expect(event).toMatchObject({ targetId: g.id, actorId: teacher.id });
  });

  it('requires 0 <= start < end <= duration', async () => {
    const { v1 } = await setup();
    expect(await code(segments.create(teacher, v1.id, warn(40, 40), ctx))).toBe(
      '422 INVALID_SEGMENT_RANGE',
    );
    expect(await code(segments.create(teacher, v1.id, warn(50, 40), ctx))).toBe(
      '422 INVALID_SEGMENT_RANGE',
    );
    expect(await code(segments.create(teacher, v1.id, warn(-1, 10), ctx))).toBe(
      '422 INVALID_SEGMENT_RANGE',
    );
    expect(await code(segments.create(teacher, v1.id, warn(290, 301), ctx))).toBe(
      '422 SEGMENT_OUTSIDE_VIDEO',
    );
    expect(await code(segments.create(teacher, v1.id, warn(0, 300), ctx))).toBe('OK');
  });

  it('needs the lesson duration', async () => {
    const { courseId, versionId, m1 } = await setup();
    const noDuration = await videos.create(
      teacher,
      courseId,
      versionId,
      m1.id,
      { title: 'X' },
      ctx,
    );
    expect(await code(segments.create(teacher, noDuration.id, warn(0, 10), ctx))).toBe(
      '422 VIDEO_DURATION_REQUIRED',
    );
  });

  it('rejects overlapping segments; touching ends are fine', async () => {
    const { v1, v2 } = await setup();
    await segments.create(teacher, v1.id, warn(30, 60), ctx);
    expect(await code(segments.create(teacher, v1.id, warn(50, 70), ctx))).toBe(
      '409 SEGMENT_OVERLAP',
    );
    expect(await code(segments.create(teacher, v1.id, warn(10, 31), ctx))).toBe(
      '409 SEGMENT_OVERLAP',
    );
    expect(await code(segments.create(teacher, v1.id, warn(35, 40), ctx))).toBe(
      '409 SEGMENT_OVERLAP',
    );
    expect(await code(segments.create(teacher, v1.id, warn(60, 70), ctx))).toBe('OK');
    expect(await code(segments.create(teacher, v1.id, warn(0, 30), ctx))).toBe('OK');
    // Another lesson has its own timeline.
    expect(await code(segments.create(teacher, v2.id, warn(30, 60), ctx))).toBe('OK');
    const list = await segments.list(teacher, v1.id);
    expect(list.map((g) => [g.startSeconds, g.endSeconds])).toEqual([
      [0, 30],
      [30, 60],
      [60, 70],
    ]);
  });

  it('an edit is checked against the other segments, not itself', async () => {
    const { v1 } = await setup();
    const a = await segments.create(teacher, v1.id, warn(10, 20), ctx);
    await segments.create(teacher, v1.id, warn(40, 50), ctx);
    expect(await code(segments.update(teacher, a.id, { endSeconds: 25 }, ctx))).toBe('OK');
    expect(await code(segments.update(teacher, a.id, { endSeconds: 45 }, ctx))).toBe(
      '409 SEGMENT_OVERLAP',
    );
    expect(await code(segments.update(teacher, a.id, { startSeconds: 30 }, ctx))).toBe(
      '422 INVALID_SEGMENT_RANGE',
    );
  });

  it('a lesson cannot be shortened below its segments', async () => {
    const { v1 } = await setup();
    await segments.create(teacher, v1.id, warn(100, 200), ctx);
    expect(await code(videos.update(teacher, v1.id, { durationSeconds: 150 }, ctx))).toBe(
      '409 SEGMENTS_OUTSIDE_DURATION',
    );
    expect(await code(videos.update(teacher, v1.id, { durationSeconds: null }, ctx))).toBe(
      '409 SEGMENTS_OUTSIDE_DURATION',
    );
    expect(await code(videos.update(teacher, v1.id, { durationSeconds: 200 }, ctx))).toBe('OK');
  });

  it('deleting a lesson deletes its segments', async () => {
    const { v1 } = await setup();
    await segments.create(teacher, v1.id, warn(1, 2), ctx);
    await videos.remove(teacher, v1.id, ctx);
    expect(store.state.segments).toHaveLength(0);
  });
});

describe('review workflow', () => {
  it('delegate creates and submits; the Teacher approves; learners then see it', async () => {
    const { courseId, v1 } = await setup();
    await access.grantPermission(
      teacher,
      courseId,
      creator.id,
      { ...flags, scopeType: 'ENTIRE_COURSE' },
      ctx,
    );
    const g = await segments.create(creator, v1.id, warn(30, 45), ctx);
    expect(await segments.approvedForPlayback(v1.id)).toEqual([]);

    const submitted = await segments.submit(creator, g.id, ctx);
    expect(submitted.status).toBe('SUBMITTED');
    // Only the Teacher reviews.
    expect(await code(segments.review(creator, g.id, { decision: 'APPROVE' }, ctx))).toBe(
      '403 DELEGATE_NOT_PERMITTED',
    );
    const approved = await segments.review(teacher, g.id, { decision: 'APPROVE' }, ctx);
    expect(approved).toMatchObject({
      status: 'APPROVED',
      approvedById: teacher.id,
      approvedAt: clock.now(),
    });
    expect((await segments.approvedForPlayback(v1.id)).map((x) => x.id)).toEqual([g.id]);
    const actions = store.state.audit
      .filter((e) => e.action.startsWith('video_segment.'))
      .map((e) => e.action);
    expect(actions).toEqual([
      'video_segment.created',
      'video_segment.submitted',
      'video_segment.approved',
    ]);
  });

  it('reject needs a comment; the author edits (back to DRAFT) and resubmits', async () => {
    const { courseId, v1 } = await setup();
    await access.grantPermission(
      teacher,
      courseId,
      creator.id,
      { ...flags, scopeType: 'ENTIRE_COURSE' },
      ctx,
    );
    const g = await segments.create(creator, v1.id, warn(30, 45), ctx);
    await segments.submit(creator, g.id, ctx);
    expect(await code(segments.review(teacher, g.id, { decision: 'REJECT' }, ctx))).toBe(
      '422 COMMENT_REQUIRED',
    );
    const rejected = await segments.review(
      teacher,
      g.id,
      { decision: 'REJECT', comment: 'Start the warning 5 seconds earlier.' },
      ctx,
    );
    expect(rejected).toMatchObject({
      status: 'REJECTED',
      reviewComment: 'Start the warning 5 seconds earlier.',
    });
    // A rejected segment can be resubmitted as is, or edited first.
    const edited = await segments.update(creator, g.id, { startSeconds: 25 }, ctx);
    expect(edited).toMatchObject({ status: 'DRAFT', reviewComment: null, startSeconds: 25 });
    expect((await segments.submit(creator, g.id, ctx)).status).toBe('SUBMITTED');
  });

  it('editing an APPROVED segment makes it DRAFT again and hides it from learners', async () => {
    const { v1 } = await setup();
    const g = await segments.create(teacher, v1.id, warn(30, 45), ctx);
    await segments.review(teacher, g.id, { decision: 'APPROVE' }, ctx); // Teacher's own draft
    expect(await segments.approvedForPlayback(v1.id)).toHaveLength(1);
    const edited = await segments.update(teacher, g.id, { warningText: 'Strong language' }, ctx);
    expect(edited).toMatchObject({ status: 'DRAFT', approvedById: null, approvedAt: null });
    expect(await segments.approvedForPlayback(v1.id)).toEqual([]);
    // An edit with no real change keeps the approval.
    await segments.review(teacher, g.id, { decision: 'APPROVE' }, ctx);
    const same = await segments.update(teacher, g.id, { warningText: 'Strong language' }, ctx);
    expect(same.status).toBe('APPROVED');
  });

  it('state rules: no double submit, no reject of a draft, no review of an approved one', async () => {
    const { v1 } = await setup();
    const g = await segments.create(teacher, v1.id, warn(30, 45), ctx);
    expect(
      await code(segments.review(teacher, g.id, { decision: 'REJECT', comment: 'No.' }, ctx)),
    ).toBe('409 INVALID_SEGMENT_STATE');
    await segments.submit(teacher, g.id, ctx);
    expect(await code(segments.submit(teacher, g.id, ctx))).toBe('409 INVALID_SEGMENT_STATE');
    await segments.review(teacher, g.id, { decision: 'APPROVE' }, ctx);
    expect(await code(segments.review(teacher, g.id, { decision: 'APPROVE' }, ctx))).toBe(
      '409 INVALID_SEGMENT_STATE',
    );
  });

  it('an Independent Course Creator approves their own segments by submitting them', async () => {
    const indie = user('COURSE_CREATOR', 'indie');
    await access.grantEntitlement(
      admin,
      indie.id,
      { canCreateCourse: true, canPublishCourse: true, activate: true, reason: 'plan' },
      ctx,
    );
    const course = await courses.create(indie, { title: 'Own course' }, ctx);
    const m = await courses.createModule(
      indie,
      course.id,
      course.draftVersionId!,
      { title: 'M' },
      ctx,
    );
    const v = await videos.create(
      indie,
      course.id,
      course.draftVersionId!,
      m.id,
      { title: 'L', durationSeconds: 60 },
      ctx,
    );
    const g = await segments.create(indie, v.id, warn(5, 10), ctx);
    expect(await code(segments.review(indie, g.id, { decision: 'APPROVE' }, ctx))).toBe(
      '403 ROLE_NOT_ALLOWED',
    );
    const approved = await segments.submit(indie, g.id, ctx);
    expect(approved).toMatchObject({ status: 'APPROVED', approvedById: indie.id });
    const event = store.state.audit.find((e) => e.action === 'video_segment.approved');
    expect(event?.metadata).toMatchObject({ independentCreator: true });
  });
});

describe('who may do what', () => {
  it('selected-module delegate: only lessons in their modules; others do not exist', async () => {
    const { courseId, versionId, m1, v1, v2 } = await setup();
    await access.grantPermission(
      teacher,
      courseId,
      creator.id,
      { ...flags, scopeType: 'SELECTED_MODULES', courseVersionId: versionId, moduleIds: [m1.id] },
      ctx,
    );
    expect(await code(segments.create(creator, v1.id, warn(1, 2), ctx))).toBe('OK');
    expect(await code(segments.create(creator, v2.id, warn(1, 2), ctx))).toBe('404 NOT_FOUND');
    expect(await code(segments.list(creator, v2.id))).toBe('404 NOT_FOUND');
    const denied = store.state.audit.filter((e) => e.action === 'authz.denied');
    expect(denied.length).toBeGreaterThan(0);
  });

  it('delegate flags: no "edit videos" → cannot create; no "can submit" → cannot submit', async () => {
    const { courseId, v1 } = await setup();
    await access.grantPermission(
      teacher,
      courseId,
      creator.id,
      { ...flags, canEditVideos: false, canSubmit: false, scopeType: 'ENTIRE_COURSE' },
      ctx,
    );
    expect(await code(segments.create(creator, v1.id, warn(1, 2), ctx))).toBe(
      '403 DELEGATE_NOT_PERMITTED',
    );
    const g = await segments.create(teacher, v1.id, warn(1, 2), ctx);
    expect(await code(segments.submit(creator, g.id, ctx))).toBe('403 DELEGATE_NOT_PERMITTED');
    expect((await segments.list(creator, v1.id)).map((x) => x.id)).toEqual([g.id]);
  });

  it('another Teacher, a learner and the Admin cannot see or change segments (404)', async () => {
    const { v1 } = await setup();
    const g = await segments.create(teacher, v1.id, warn(1, 2), ctx);
    for (const outsider of [teacher2, learner, admin]) {
      expect(await code(segments.list(outsider, v1.id))).toBe('404 NOT_FOUND');
      expect(await code(segments.create(outsider, v1.id, warn(5, 6), ctx))).toBe('404 NOT_FOUND');
      expect(await code(segments.review(outsider, g.id, { decision: 'APPROVE' }, ctx))).toBe(
        '404 NOT_FOUND',
      );
    }
  });

  it('a revoked entitlement stops the owner editing but not reading', async () => {
    const { v1 } = await setup();
    const ent = store.state.entitlements.find((e) => e.userId === teacher.id)!;
    await access.revokeEntitlement(admin, ent.id, 'plan ended', ctx);
    expect(await code(segments.create(teacher, v1.id, warn(1, 2), ctx))).toBe(
      '403 ENTITLEMENT_REQUIRED',
    );
    expect(await code(segments.list(teacher, v1.id))).toBe('OK');
  });
});

describe('versions', () => {
  it('segments of a published version cannot change (409 VERSION_NOT_EDITABLE)', async () => {
    const { versionId, v1 } = await setup();
    const g = await segments.create(teacher, v1.id, warn(1, 2), ctx);
    publish(versionId);
    expect(await code(segments.create(teacher, v1.id, warn(5, 6), ctx))).toBe(
      '409 VERSION_NOT_EDITABLE',
    );
    expect(await code(segments.update(teacher, g.id, { endSeconds: 3 }, ctx))).toBe(
      '409 VERSION_NOT_EDITABLE',
    );
    expect(await code(segments.submit(teacher, g.id, ctx))).toBe('409 VERSION_NOT_EDITABLE');
    expect(await code(segments.remove(teacher, g.id, ctx))).toBe('409 VERSION_NOT_EDITABLE');
    expect(await code(segments.list(teacher, v1.id))).toBe('OK');
  });

  it('a new draft version copies segments with their review state', async () => {
    const { courseId, versionId, v1 } = await setup();
    const a = await segments.create(teacher, v1.id, warn(10, 20), ctx);
    await segments.review(teacher, a.id, { decision: 'APPROVE' }, ctx);
    await segments.create(teacher, v1.id, warn(30, 40, 'Loud noise'), ctx);
    publish(versionId);
    const draft = await courses.createDraftVersion(teacher, courseId, ctx);
    const copy = draft.modules[0]!.videos[0]!;
    const copied = await segments.list(teacher, copy.id);
    expect(copied.map((g) => [g.startSeconds, g.endSeconds, g.status, g.approvedById])).toEqual([
      [10, 20, 'APPROVED', teacher.id],
      [30, 40, 'DRAFT', null],
    ]);
    expect(copied.every((g) => g.videoId === copy.id)).toBe(true);
    // The copy can be edited; the published one stays as it was.
    await segments.update(teacher, copied[0]!.id, { endSeconds: 25 }, ctx);
    expect((await segments.list(teacher, v1.id))[0]).toMatchObject({
      endSeconds: 20,
      status: 'APPROVED',
    });
  });
});
