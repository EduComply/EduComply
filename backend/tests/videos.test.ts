/**
 * SCRUM-17 video lessons: use cases with the in-memory AccessStore (MOCK of PostgreSQL with the
 * same invariants). HTTP mapping is covered by tests/videosHttp.test.ts; the database rules by
 * tests/db/videos.test.ts.
 */
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { AccessService } from '../src/modules/access/application/accessService.js';
import type { Clock } from '../src/modules/access/application/ports.js';
import type { AuthUser } from '../src/modules/auth/application/ports.js';
import { CourseService } from '../src/modules/courses/application/courseService.js';
import { VideoService } from '../src/modules/courses/application/videoService.js';
import type { StoredRoleName } from '../src/modules/users/domain/roles.js';
import { MemoryAccess } from './support/memoryAccess.js';

const clock: Clock = { now: () => new Date('2026-12-11T10:00:00.000Z') };
const ctx = { requestId: 'req-videos' };
const flags = { canView: true, canEditVideos: true, canEditQuizzes: false, canSubmit: true };

let users: Map<string, AuthUser>;
let store: MemoryAccess;
let access: AccessService;
let courses: CourseService;
let videos: VideoService;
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

beforeEach(async () => {
  users = new Map();
  store = new MemoryAccess(users);
  access = new AccessService(store, clock);
  courses = new CourseService(store, clock, (db, list) => access.permissionViews(db, list));
  videos = new VideoService(store, clock);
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

async function courseWithModules(count = 2) {
  const course = await courses.create(teacher, { title: 'Respect at Work' }, ctx);
  const versionId = course.draftVersionId!;
  const modules = [];
  for (let i = 1; i <= count; i++) {
    modules.push(
      await courses.createModule(teacher, course.id, versionId, { title: `M${i}` }, ctx),
    );
  }
  return { courseId: course.id, versionId, modules };
}

const lesson = (title: string, extra: object = {}) => ({ title, durationSeconds: 120, ...extra });

describe('owner (Teacher with an entitlement)', () => {
  it('adds lessons in order, with defaults, and audits each one', async () => {
    const { courseId, versionId, modules } = await courseWithModules();
    const m1 = modules[0]!.id;
    const a = await videos.create(teacher, courseId, versionId, m1, lesson('Intro'), ctx);
    const b = await videos.create(
      teacher,
      courseId,
      versionId,
      m1,
      lesson('Signs', { storageKey: 'videos/signs.mp4', requiredWatchPercent: 90 }),
      ctx,
    );
    expect([a.sequenceOrder, b.sequenceOrder]).toEqual([1, 2]);
    expect(a).toMatchObject({
      requiredWatchPercent: 100,
      storageKey: null,
      createdById: teacher.id,
    });
    expect(b).toMatchObject({ storageKey: 'videos/signs.mp4', requiredWatchPercent: 90 });
    expect(store.state.audit.filter((e) => e.action === 'video.created')).toHaveLength(2);

    const version = await courses.getVersion(teacher, courseId, versionId);
    expect(version.modules[0]!.videos.map((v) => v.title)).toEqual(['Intro', 'Signs']);
    expect(version.modules[1]!.videos).toEqual([]);
  });

  it('edits a lesson (audited with the changed fields) and clears an optional field', async () => {
    const { courseId, versionId, modules } = await courseWithModules();
    const v = await videos.create(
      teacher,
      courseId,
      versionId,
      modules[0]!.id,
      lesson('Intro', { storageKey: 'videos/a.mp4' }),
      ctx,
    );
    const updated = await videos.update(
      teacher,
      v.id,
      { title: 'Introduction', storageKey: null },
      ctx,
    );
    expect(updated).toMatchObject({
      title: 'Introduction',
      storageKey: null,
      durationSeconds: 120,
    });
    const event = store.state.audit.find((e) => e.action === 'video.updated');
    expect(event?.metadata).toMatchObject({ fields: ['title', 'storageKey'] });
  });

  it('reorders lessons; the new order must list every lesson exactly once', async () => {
    const { courseId, versionId, modules } = await courseWithModules();
    const m1 = modules[0]!.id;
    const [a, b, c] = [
      await videos.create(teacher, courseId, versionId, m1, lesson('A'), ctx),
      await videos.create(teacher, courseId, versionId, m1, lesson('B'), ctx),
      await videos.create(teacher, courseId, versionId, m1, lesson('C'), ctx),
    ];
    const ordered = await videos.reorder(
      teacher,
      courseId,
      versionId,
      m1,
      [c!.id, a!.id, b!.id],
      ctx,
    );
    expect(ordered.map((v) => [v.title, v.sequenceOrder])).toEqual([
      ['C', 1],
      ['A', 2],
      ['B', 3],
    ]);
    for (const bad of [
      [a!.id, b!.id],
      [a!.id, a!.id, b!.id],
      [a!.id, b!.id, randomUUID()],
    ]) {
      expect(await code(videos.reorder(teacher, courseId, versionId, m1, bad, ctx))).toBe(
        '422 INVALID_ORDER',
      );
    }
    expect(store.state.audit.filter((e) => e.action === 'video.reordered')).toHaveLength(1);
  });

  it('removing a lesson closes the gap in the order (audited)', async () => {
    const { courseId, versionId, modules } = await courseWithModules();
    const m1 = modules[0]!.id;
    const a = await videos.create(teacher, courseId, versionId, m1, lesson('A'), ctx);
    await videos.create(teacher, courseId, versionId, m1, lesson('B'), ctx);
    await videos.create(teacher, courseId, versionId, m1, lesson('C'), ctx);
    await videos.remove(teacher, a.id, ctx);
    const left = await videos.list(teacher, courseId, versionId, m1);
    expect(left.map((v) => [v.title, v.sequenceOrder])).toEqual([
      ['B', 1],
      ['C', 2],
    ]);
    expect(store.state.audit.some((e) => e.action === 'video.deleted')).toBe(true);
  });

  it('lessons change only in DRAFT versions: 409 VERSION_NOT_EDITABLE otherwise', async () => {
    const { courseId, versionId, modules } = await courseWithModules();
    const m1 = modules[0]!.id;
    const v = await videos.create(teacher, courseId, versionId, m1, lesson('A'), ctx);
    const version = store.state.versions.find((x) => x.id === versionId)!;
    version.status = 'PUBLISHED';
    expect(await code(videos.create(teacher, courseId, versionId, m1, lesson('B'), ctx))).toBe(
      '409 VERSION_NOT_EDITABLE',
    );
    expect(await code(videos.update(teacher, v.id, { title: 'X' }, ctx))).toBe(
      '409 VERSION_NOT_EDITABLE',
    );
    expect(await code(videos.remove(teacher, v.id, ctx))).toBe('409 VERSION_NOT_EDITABLE');
    expect(await code(videos.reorder(teacher, courseId, versionId, m1, [v.id], ctx))).toBe(
      '409 VERSION_NOT_EDITABLE',
    );
    // Reading a published lesson is still allowed.
    expect(await code(videos.get(teacher, v.id))).toBe('OK');
  });

  it('needs an effective entitlement to change lessons, but can still view them', async () => {
    const { courseId, versionId, modules } = await courseWithModules();
    const m1 = modules[0]!.id;
    const v = await videos.create(teacher, courseId, versionId, m1, lesson('A'), ctx);
    const ent = store.state.entitlements.find((e) => e.userId === teacher.id)!;
    ent.status = 'REVOKED';
    ent.revokedAt = clock.now();
    expect(await code(videos.create(teacher, courseId, versionId, m1, lesson('B'), ctx))).toBe(
      '403 ENTITLEMENT_REQUIRED',
    );
    expect(await code(videos.list(teacher, courseId, versionId, m1))).toBe('OK');
    expect(await code(videos.get(teacher, v.id))).toBe('OK');
  });

  it('a module of another version or course is not found', async () => {
    const mine = await courseWithModules();
    const other = await courses.create(teacher, { title: 'Other' }, ctx);
    const otherModule = await courses.createModule(
      teacher,
      other.id,
      other.draftVersionId!,
      { title: 'X' },
      ctx,
    );
    expect(
      await code(
        videos.create(teacher, mine.courseId, mine.versionId, otherModule.id, lesson('A'), ctx),
      ),
    ).toBe('404 NOT_FOUND');
  });
});

describe('who else may touch lessons', () => {
  it('another Teacher, an Admin and a Learner get 404 (no existence leak); attempts are audited', async () => {
    const { courseId, versionId, modules } = await courseWithModules();
    const m1 = modules[0]!.id;
    const v = await videos.create(teacher, courseId, versionId, m1, lesson('A'), ctx);
    for (const who of [teacher2, admin, learner]) {
      expect(await code(videos.list(who, courseId, versionId, m1))).toBe('404 NOT_FOUND');
      expect(await code(videos.get(who, v.id))).toBe('404 NOT_FOUND');
      expect(await code(videos.create(who, courseId, versionId, m1, lesson('X'), ctx))).toBe(
        '404 NOT_FOUND',
      );
      expect(await code(videos.update(who, v.id, { title: 'X' }, ctx))).toBe('404 NOT_FOUND');
      expect(await code(videos.remove(who, v.id, ctx))).toBe('404 NOT_FOUND');
    }
    expect(store.state.audit.filter((e) => e.action === 'authz.denied').length).toBeGreaterThan(0);
  });

  it('a delegated Creator with "edit videos" edits only inside the delegated modules', async () => {
    const { courseId, versionId, modules } = await courseWithModules();
    const [m1, m2] = [modules[0]!.id, modules[1]!.id];
    await access.grantPermission(
      teacher,
      courseId,
      creator.id,
      { ...flags, scopeType: 'SELECTED_MODULES', courseVersionId: versionId, moduleIds: [m2] },
      ctx,
    );
    const inScope = await videos.create(creator, courseId, versionId, m2, lesson('Mine'), ctx);
    expect(inScope.createdById).toBe(creator.id);
    expect(await code(videos.update(creator, inScope.id, { title: 'Mine 2' }, ctx))).toBe('OK');

    const outside = await videos.create(teacher, courseId, versionId, m1, lesson('Teacher'), ctx);
    expect(await code(videos.create(creator, courseId, versionId, m1, lesson('X'), ctx))).toBe(
      '404 NOT_FOUND',
    );
    expect(await code(videos.get(creator, outside.id))).toBe('404 NOT_FOUND');
    expect(await code(videos.update(creator, outside.id, { title: 'X' }, ctx))).toBe(
      '404 NOT_FOUND',
    );
  });

  it('a delegated Creator without "edit videos" can view but not change lessons (403)', async () => {
    const { courseId, versionId, modules } = await courseWithModules();
    const m1 = modules[0]!.id;
    const v = await videos.create(teacher, courseId, versionId, m1, lesson('A'), ctx);
    await access.grantPermission(
      teacher,
      courseId,
      creator.id,
      { ...flags, canEditVideos: false, scopeType: 'ENTIRE_COURSE' },
      ctx,
    );
    expect(await code(videos.list(creator, courseId, versionId, m1))).toBe('OK');
    expect(await code(videos.update(creator, v.id, { title: 'X' }, ctx))).toBe('403 FORBIDDEN');
    expect(await code(videos.create(creator, courseId, versionId, m1, lesson('B'), ctx))).toBe(
      '403 FORBIDDEN',
    );
  });

  it('a revoked delegation stops lesson editing on the next request', async () => {
    const { courseId, versionId, modules } = await courseWithModules();
    const m1 = modules[0]!.id;
    const grant = await access.grantPermission(
      teacher,
      courseId,
      creator.id,
      { ...flags, scopeType: 'ENTIRE_COURSE' },
      ctx,
    );
    expect(await code(videos.create(creator, courseId, versionId, m1, lesson('A'), ctx))).toBe(
      'OK',
    );
    await access.revokePermission(teacher, grant.id, 'project ended', ctx);
    expect(await code(videos.create(creator, courseId, versionId, m1, lesson('B'), ctx))).toBe(
      '404 NOT_FOUND',
    );
  });
});
