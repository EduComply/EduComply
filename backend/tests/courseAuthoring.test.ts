/**
 * SCRUM-17 course authoring: edit, archive and (later commits) new draft versions, with the
 * in-memory AccessStore (MOCK of PostgreSQL with the same invariants).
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
