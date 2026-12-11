/**
 * SCRUM-17 course authoring: edit, archive and (later commits) new draft versions, with the
 * in-memory AccessStore (MOCK of PostgreSQL with the same invariants).
 */
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AccessService } from '../src/modules/access/application/accessService.js';
import type { Clock } from '../src/modules/access/application/ports.js';
import type { AuthUser } from '../src/modules/auth/application/ports.js';
import { CourseService } from '../src/modules/courses/application/courseService.js';
import { VideoService } from '../src/modules/courses/application/videoService.js';
import type { StoredRoleName } from '../src/modules/users/domain/roles.js';
import { MemoryAccess } from './support/memoryAccess.js';

const clock: Clock = { now: () => new Date('2026-12-11T10:00:00.000Z') };
const ctx = { requestId: 'req-authoring' };
const flags = { canView: true, canEditVideos: true, canEditQuizzes: true, canSubmit: true };

let users: Map<string, AuthUser>;
let store: MemoryAccess;
let access: AccessService;
let courses: CourseService;
let videos: VideoService;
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
  for (const holder of [teacher, teacher2]) {
    await access.grantEntitlement(
      admin,
      holder.id,
      { canCreateCourse: true, canPublishCourse: true, activate: true, reason: 'plan' },
      ctx,
    );
  }
});

describe('course edit (course.update)', () => {
  it('the owner edits title and description; only changed fields are audited', async () => {
    const course = await courses.create(teacher, { title: 'Draft title' }, ctx);
    const updated = await courses.update(
      teacher,
      course.id,
      { title: 'Respect at Work', description: 'Workplace conduct' },
      ctx,
    );
    expect(updated).toMatchObject({ title: 'Respect at Work', description: 'Workplace conduct' });
    expect(updated.ownerId).toBe(teacher.id);
    const event = store.state.audit.find((e) => e.action === 'course.updated');
    expect(event?.metadata).toEqual({ fields: ['title', 'description'] });

    await courses.update(teacher, course.id, { title: 'Respect at Work' }, ctx);
    expect(store.state.audit.filter((e) => e.action === 'course.updated')).toHaveLength(1);

    expect(
      (await courses.update(teacher, course.id, { description: null }, ctx)).description,
    ).toBeNull();
  });

  it('another Teacher or a delegated Creator cannot edit the course', async () => {
    const course = await courses.create(teacher, { title: 'Mine' }, ctx);
    await access.grantPermission(
      teacher,
      course.id,
      creator.id,
      { ...flags, scopeType: 'ENTIRE_COURSE' },
      ctx,
    );
    expect(await code(courses.update(teacher2, course.id, { title: 'X' }, ctx))).toBe(
      '404 NOT_FOUND',
    );
    expect(await code(courses.update(creator, course.id, { title: 'X' }, ctx))).toBe(
      '403 FORBIDDEN',
    );
    expect(store.state.courses[0]!.title).toBe('Mine');
    expect(store.state.audit.some((e) => e.action === 'authz.denied')).toBe(true);
  });

  it('the owner needs an effective entitlement to edit', async () => {
    const course = await courses.create(teacher, { title: 'Mine' }, ctx);
    const ent = store.state.entitlements.find((e) => e.userId === teacher.id)!;
    ent.status = 'REVOKED';
    ent.revokedAt = clock.now();
    expect(await code(courses.update(teacher, course.id, { title: 'X' }, ctx))).toBe(
      '403 ENTITLEMENT_REQUIRED',
    );
  });
});

describe('course archive (course.archive)', () => {
  it('archives one-way, with a reason; afterwards nothing can change', async () => {
    const course = await courses.create(teacher, { title: 'Old course' }, ctx);
    const versionId = course.draftVersionId!;
    const m1 = await courses.createModule(teacher, course.id, versionId, { title: 'M1' }, ctx);

    const archived = await courses.archive(teacher, course.id, 'replaced by a new course', ctx);
    expect(archived.status).toBe('ARCHIVED');
    expect(archived.archivedAt).toEqual(clock.now());
    const event = store.state.audit.find((e) => e.action === 'course.archived');
    expect(event).toMatchObject({ reason: 'replaced by a new course' });

    expect(await code(courses.archive(teacher, course.id, 'again', ctx))).toBe(
      '409 COURSE_ARCHIVED',
    );
    expect(await code(courses.update(teacher, course.id, { title: 'X' }, ctx))).toBe(
      '403 FORBIDDEN',
    );
    expect(
      await code(courses.createModule(teacher, course.id, versionId, { title: 'M2' }, ctx)),
    ).toBe('403 FORBIDDEN');
    expect(
      await code(videos.create(teacher, course.id, versionId, m1.id, { title: 'A' }, ctx)),
    ).toBe('403 FORBIDDEN');
    // The owner can still read it.
    expect(await code(courses.get(teacher, course.id))).toBe('OK');
  });

  it('only the owner archives; others get 404 or 403 and nothing changes', async () => {
    const course = await courses.create(teacher, { title: 'Mine' }, ctx);
    await access.grantPermission(
      teacher,
      course.id,
      creator.id,
      { ...flags, scopeType: 'ENTIRE_COURSE' },
      ctx,
    );
    expect(await code(courses.archive(teacher2, course.id, 'not mine', ctx))).toBe('404 NOT_FOUND');
    expect(await code(courses.archive(admin, course.id, 'admin cleanup', ctx))).toBe(
      '404 NOT_FOUND',
    );
    expect(await code(courses.archive(creator, course.id, 'delegate', ctx))).toBe('403 FORBIDDEN');
    expect(store.state.courses[0]!.status).toBe('DRAFT');
  });

  it('an archived course no longer gives delegated access', async () => {
    const course = await courses.create(teacher, { title: 'Mine' }, ctx);
    await access.grantPermission(
      teacher,
      course.id,
      creator.id,
      { ...flags, scopeType: 'ENTIRE_COURSE' },
      ctx,
    );
    expect(await code(courses.get(creator, course.id))).toBe('OK');
    await courses.archive(teacher, course.id, 'finished', ctx);
    expect(await code(courses.get(creator, course.id))).toBe('404 NOT_FOUND');
  });
});

describe('new draft version (version.create)', () => {
  async function publishedCourse() {
    const course = await courses.create(teacher, { title: 'Respect at Work' }, ctx);
    const v1 = course.draftVersionId!;
    const m1 = await courses.createModule(teacher, course.id, v1, { title: 'M1' }, ctx);
    const m2 = await courses.createModule(teacher, course.id, v1, { title: 'M2' }, ctx);
    await videos.create(teacher, course.id, v1, m1.id, { title: 'A', durationSeconds: 60 }, ctx);
    await videos.create(
      teacher,
      course.id,
      v1,
      m1.id,
      { title: 'B', storageKey: 'videos/b.mp4', requiredWatchPercent: 90 },
      ctx,
    );
    await videos.create(teacher, course.id, v1, m2.id, { title: 'C' }, ctx);
    // Publishing arrives with SCRUM-58; mark v1 published directly in the store.
    const row = store.state.versions.find((v) => v.id === v1)!;
    Object.assign(row, {
      status: 'PUBLISHED',
      publishedAt: clock.now(),
      contentHash: 'x'.repeat(64),
    });
    return { courseId: course.id, v1, m1, m2 };
  }

  it('copies modules and lessons, in order, into version 2 (DRAFT); audited', async () => {
    const { courseId, v1 } = await publishedCourse();
    const draft = await courses.createDraftVersion(teacher, courseId, ctx);
    expect(draft).toMatchObject({ versionNumber: 2, status: 'DRAFT', title: 'Respect at Work' });
    expect(draft.modules.map((m) => m.title)).toEqual(['M1', 'M2']);
    expect(draft.modules[0]!.videos.map((v) => [v.title, v.sequenceOrder])).toEqual([
      ['A', 1],
      ['B', 2],
    ]);
    expect(draft.modules[0]!.videos[1]).toMatchObject({
      storageKey: 'videos/b.mp4',
      requiredWatchPercent: 90,
    });
    expect(draft.modules.every((m) => m.courseVersionId === draft.id)).toBe(true);
    const old = await courses.getVersion(teacher, courseId, v1);
    expect(old.status).toBe('PUBLISHED');
    expect(old.modules[0]!.videos).toHaveLength(2);
    const event = store.state.audit.find((e) => e.action === 'course_version.created');
    expect(event?.metadata).toMatchObject({ copiedFromVersionId: v1, modules: 2, videos: 3 });

    // The copy is editable; the published version is not.
    const copyLesson = draft.modules[0]!.videos[0]!;
    expect(await code(videos.update(teacher, copyLesson.id, { title: 'A2' }, ctx))).toBe('OK');
  });

  it('at most one draft per course (409 DRAFT_EXISTS)', async () => {
    const course = await courses.create(teacher, { title: 'Draft only' }, ctx);
    expect(await code(courses.createDraftVersion(teacher, course.id, ctx))).toBe(
      '409 DRAFT_EXISTS',
    );
    const { courseId } = await publishedCourse();
    await courses.createDraftVersion(teacher, courseId, ctx);
    expect(await code(courses.createDraftVersion(teacher, courseId, ctx))).toBe('409 DRAFT_EXISTS');
  });

  it('only the owner with an entitlement creates versions', async () => {
    const { courseId } = await publishedCourse();
    await access.grantPermission(
      teacher,
      courseId,
      creator.id,
      { ...flags, scopeType: 'ENTIRE_COURSE' },
      ctx,
    );
    expect(await code(courses.createDraftVersion(teacher2, courseId, ctx))).toBe('404 NOT_FOUND');
    expect(await code(courses.createDraftVersion(creator, courseId, ctx))).toBe('403 FORBIDDEN');
  });

  it('D-7 (pending, current rule): entire-course access covers the new draft; selected-module access stays on its version', async () => {
    const { courseId, v1, m2 } = await publishedCourse();
    const other = user('COURSE_CREATOR', 'creator2');
    await access.grantPermission(
      teacher,
      courseId,
      creator.id,
      { ...flags, scopeType: 'ENTIRE_COURSE' },
      ctx,
    );
    await access.grantPermission(
      teacher,
      courseId,
      other.id,
      { ...flags, scopeType: 'SELECTED_MODULES', courseVersionId: v1, moduleIds: [m2.id] },
      ctx,
    );
    const draft = await courses.createDraftVersion(teacher, courseId, ctx);
    const forEntire = await courses.getVersion(creator, courseId, draft.id);
    expect(forEntire.modules).toHaveLength(2);
    const forSelected = await courses.getVersion(other, courseId, draft.id);
    expect(forSelected.modules).toHaveLength(0);
    expect(forSelected.restricted).toBe(true);
  });
});

describe('GET /courses list batching (review finding F-13)', () => {
  it('lists owned courses with a fixed number of reads, whatever the page size', async () => {
    const a = await courses.create(teacher, { title: 'Course A' }, ctx);
    const b = await courses.create(teacher, { title: 'Course B' }, ctx);
    await courses.create(teacher2, { title: 'Not mine' }, ctx);
    // Course B has a published v1 and a draft v2.
    const v1 = store.state.versions.find((v) => v.id === b.draftVersionId)!;
    Object.assign(v1, {
      status: 'PUBLISHED',
      publishedAt: clock.now(),
      contentHash: 'x'.repeat(64),
    });
    const v2 = await courses.createDraftVersion(teacher, b.id, ctx);

    const calls = new Map<string, number>();
    const realRead = Object.getOwnPropertyDescriptor(MemoryAccess.prototype, 'read')!.get!;
    vi.spyOn(store, 'read', 'get').mockImplementation(function (this: MemoryAccess) {
      const reader = realRead.call(store) as unknown as Record<string, unknown>;
      return new Proxy(reader, {
        get(target, key: string) {
          const value = target[key];
          if (typeof value !== 'function') return value;
          return (...args: unknown[]) => {
            calls.set(key, (calls.get(key) ?? 0) + 1);
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          };
        },
      }) as never;
    });

    const result = await courses.listOwned(teacher, 20);
    vi.restoreAllMocks();

    expect(result.data.map((c) => c.title).sort()).toEqual(['Course A', 'Course B']);
    const byId = new Map(result.data.map((c) => [c.id, c]));
    expect(byId.get(a.id)).toMatchObject({
      draftVersionId: a.draftVersionId,
      latestVersionNumber: 1,
      access: { relation: 'OWNER' },
    });
    expect(byId.get(b.id)).toMatchObject({ draftVersionId: v2.id, latestVersionNumber: 2 });
    expect(byId.get(a.id)!.owner).toMatchObject({ id: teacher.id });
    expect(calls.get('listVersions') ?? 0).toBe(0);
    expect(calls.get('getActivePermission') ?? 0).toBe(0);
    expect(calls.get('listVersionsForCourses')).toBe(1);
    expect(calls.get('listOwnedCourses')).toBe(1);
  });
});
