/**
 * Phase 2 use cases (entitlements, course ownership, delegation, role-change revocation) with
 * the in-memory AccessStore (MOCK of PostgreSQL with the same invariants). HTTP mapping is
 * covered by tests/accessHttp.test.ts; the PostgreSQL adapter by tests/db/access.test.ts.
 */
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  AccessService,
  activatePending,
  revokeAccessOnRoleChange,
} from '../src/modules/access/application/accessService.js';
import type { Clock } from '../src/modules/access/application/ports.js';
import type { AuthUser } from '../src/modules/auth/application/ports.js';
import { CourseService } from '../src/modules/courses/application/courseService.js';
import type { StoredRoleName } from '../src/modules/users/domain/roles.js';
import { MemoryAccess } from './support/memoryAccess.js';

let now = new Date('2026-12-05T10:00:00.000Z');
const clock: Clock = { now: () => now };
const DAY = 86_400_000;
const ctx = { requestId: 'req-test' };

let users: Map<string, AuthUser>;
let store: MemoryAccess;
let access: AccessService;
let courses: CourseService;

function user(role: StoredRoleName, name = role.toLowerCase()): AuthUser {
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
    createdAt: now,
    updatedAt: now,
  };
  users.set(u.id, u);
  return u;
}

const code = (p: Promise<unknown>) =>
  p.then(
    () => 'OK',
    (e: { status?: number; code?: string }) => `${e.status} ${e.code}`,
  );

async function entitle(admin: AuthUser, holder: AuthUser, extra: Record<string, unknown> = {}) {
  return access.grantEntitlement(
    admin,
    holder.id,
    {
      canCreateCourse: true,
      canPublishCourse: true,
      activate: true,
      reason: 'paid annual plan',
      ...extra,
    },
    ctx,
  );
}

let admin: AuthUser;
let teacher: AuthUser;
let teacher2: AuthUser;
let creator: AuthUser;
let creator2: AuthUser;
let learner: AuthUser;

beforeEach(() => {
  now = new Date('2026-12-05T10:00:00.000Z');
  users = new Map();
  store = new MemoryAccess(users);
  access = new AccessService(store, clock);
  courses = new CourseService(store, clock, (db, list) => access.permissionViews(db, list));
  admin = user('ADMIN', 'admin');
  teacher = user('TEACHER', 'teacher');
  teacher2 = user('TEACHER', 'teacher2');
  creator = user('COURSE_CREATOR', 'creator');
  creator2 = user('COURSE_CREATOR', 'creator2');
  learner = user('LEARNER', 'learner');
});

async function teacherCourseWithModules(owner = teacher, count = 3) {
  const course = await courses.create(owner, { title: 'Respect at Work' }, ctx);
  const versionId = course.draftVersionId!;
  const modules = [];
  for (let i = 1; i <= count; i++) {
    modules.push(
      await courses.createModule(owner, course.id, versionId, { title: `Module ${i}` }, ctx),
    );
  }
  return { course, versionId, modules };
}

const flags = { canView: true, canEditVideos: true, canEditQuizzes: false, canSubmit: true };

describe('entitlements (Admin authorization, no payment)', () => {
  it('Admin authorizes an eligible Teacher; the entitlement is effective and audited', async () => {
    const view = await entitle(admin, teacher, { expiresAt: new Date(now.getTime() + 30 * DAY) });
    expect(view).toMatchObject({
      status: 'ACTIVE',
      effective: true,
      source: 'ADMIN_AUTHORIZATION',
    });
    expect(store.state.audit.at(-1)).toMatchObject({
      action: 'entitlement.granted',
      actorId: admin.id,
      requestId: 'req-test',
    });
    expect((await access.myPermissions(teacher)).capabilities).toContain('course.create');
  });

  it('non-Admins cannot grant, activate or revoke entitlements (independent access included)', async () => {
    for (const who of [teacher, creator, learner]) {
      expect(await code(entitle(who, creator))).toBe('403 FORBIDDEN');
    }
    const pending = await entitle(admin, creator, { activate: false });
    expect(await code(access.activateEntitlement(teacher, pending.id, 'self service', ctx))).toBe(
      '403 FORBIDDEN',
    );
    expect(await code(access.revokeEntitlement(teacher, pending.id, 'not mine', ctx))).toBe(
      '403 FORBIDDEN',
    );
  });

  it('Learners and Admins cannot receive an entitlement', async () => {
    expect(await code(entitle(admin, learner))).toBe('422 ENTITLEMENT_NOT_ELIGIBLE');
    expect(await code(entitle(admin, admin))).toBe('422 ENTITLEMENT_NOT_ELIGIBLE');
  });

  it('PENDING denies protected actions until an Admin activates it', async () => {
    const pending = await entitle(admin, creator, { activate: false });
    expect(pending).toMatchObject({ status: 'PENDING', effective: false });
    expect(await code(courses.create(creator, { title: 'Mine' }, ctx))).toBe(
      '403 ENTITLEMENT_REQUIRED',
    );
    await access.activateEntitlement(admin, pending.id, 'payment confirmed offline', ctx);
    expect(await code(courses.create(creator, { title: 'Mine' }, ctx))).toBe('OK');
  });

  it('a future-dated entitlement denies access before it starts', async () => {
    await entitle(admin, teacher, { validFrom: new Date(now.getTime() + 2 * DAY) });
    expect(await code(courses.create(teacher, { title: 'Too early' }, ctx))).toBe(
      '403 ENTITLEMENT_REQUIRED',
    );
    now = new Date(now.getTime() + 3 * DAY);
    expect(await code(courses.create(teacher, { title: 'On time' }, ctx))).toBe('OK');
  });

  it('expiry is checked against server time even while the row still says ACTIVE', async () => {
    await entitle(admin, teacher, { expiresAt: new Date(now.getTime() + DAY) });
    expect(await code(courses.create(teacher, { title: 'Before expiry' }, ctx))).toBe('OK');
    now = new Date(now.getTime() + 2 * DAY);
    expect(store.state.entitlements[0]!.status).toBe('ACTIVE');
    expect(await code(courses.create(teacher, { title: 'After expiry' }, ctx))).toBe(
      '403 ENTITLEMENT_REQUIRED',
    );
    expect((await access.myPermissions(teacher)).entitlement.status).toBe('EXPIRED');
  });

  it('a REVOKED entitlement denies protected actions and history is kept', async () => {
    const e = await entitle(admin, teacher);
    await access.revokeEntitlement(admin, e.id, 'refund requested', ctx);
    expect(await code(courses.create(teacher, { title: 'x' }, ctx))).toBe(
      '403 ENTITLEMENT_REQUIRED',
    );
    const again = await entitle(admin, teacher);
    expect(again.status).toBe('ACTIVE');
    expect((await access.userEntitlements(admin, teacher.id)).map((x) => x.status)).toEqual([
      'ACTIVE',
      'REVOKED',
    ]);
  });

  it('prevents a duplicate open entitlement; an expired ACTIVE one is closed first', async () => {
    await entitle(admin, teacher, { expiresAt: new Date(now.getTime() + DAY) });
    expect(await code(entitle(admin, teacher))).toBe('409 ENTITLEMENT_EXISTS');
    now = new Date(now.getTime() + 2 * DAY);
    expect(await code(entitle(admin, teacher))).toBe('OK');
    expect(store.state.entitlements.map((e) => e.status).sort()).toEqual(['ACTIVE', 'EXPIRED']);
    expect(store.state.audit.some((a) => a.action === 'entitlement.expired')).toBe(true);
  });

  it('rejects invalid terms', async () => {
    expect(
      await code(entitle(admin, teacher, { canCreateCourse: false, canPublishCourse: true })),
    ).toBe('422 INVALID_TERMS');
    expect(await code(entitle(admin, teacher, { expiresAt: new Date(now.getTime() - DAY) }))).toBe(
      '422 INVALID_TERMS',
    );
  });

  it('the activation boundary accepts only trusted activations of PENDING entitlements', async () => {
    const pending = await entitle(admin, creator, { activate: false });
    const activated = await store.transaction((tx) =>
      activatePending(
        tx,
        pending.id,
        { kind: 'DEVELOPMENT_FIXTURE', operator: 'cli:test', reason: 'local fixture' },
        clock,
      ),
    );
    expect(activated.status).toBe('ACTIVE');
    expect(store.state.audit.at(-1)).toMatchObject({
      action: 'entitlement.activated',
      actorId: null,
      metadata: { activation: 'DEVELOPMENT_FIXTURE' },
    });
    expect(
      await code(
        store.transaction((tx) =>
          activatePending(
            tx,
            pending.id,
            { kind: 'ADMIN_AUTHORIZATION', adminId: admin.id, reason: 'x' },
            clock,
          ),
        ),
      ),
    ).toBe('409 INVALID_STATE');
  });
});

describe('course ownership', () => {
  it('an entitled Teacher creates an owned course with draft version 1 (owner set by server)', async () => {
    await entitle(admin, teacher);
    const course = await courses.create(teacher, { title: 'Respect at Work' }, ctx);
    expect(course).toMatchObject({
      ownerId: teacher.id,
      createdById: teacher.id,
      status: 'DRAFT',
      latestVersionNumber: 1,
      access: { relation: 'OWNER' },
    });
    expect(course.courseCode).toMatch(/^EC-[A-Z0-9]{6}$/);
    expect(store.state.audit.some((a) => a.action === 'course.created')).toBe(true);
  });

  it('the owner can never be another user (no impersonation through the request)', async () => {
    await entitle(admin, teacher);
    // The use case has no owner input at all; the caller always becomes owner and creator.
    const course = await courses.create(teacher, { title: 'Mine' } as never, ctx);
    expect(course.ownerId).toBe(teacher.id);
  });

  it('lists only courses the caller owns (scope filter in the query)', async () => {
    await entitle(admin, teacher);
    await entitle(admin, teacher2);
    await courses.create(teacher, { title: 'A' }, ctx);
    await courses.create(teacher2, { title: 'B' }, ctx);
    const page = await courses.listOwned(teacher, 25);
    expect(page.data.map((c) => c.title)).toEqual(['A']);
  });

  it('another Teacher gets 404 for a course they do not own', async () => {
    await entitle(admin, teacher);
    await entitle(admin, teacher2);
    const course = await courses.create(teacher, { title: 'A' }, ctx);
    expect(await code(courses.get(teacher2, course.id))).toBe('404 NOT_FOUND');
    expect(
      await code(
        courses.createModule(teacher2, course.id, course.draftVersionId!, { title: 'x' }, ctx),
      ),
    ).toBe('404 NOT_FOUND');
    expect(store.state.audit.at(-1)).toMatchObject({
      action: 'authz.denied',
      actorId: teacher2.id,
    });
  });

  it('modules get the next sequence order and only DRAFT versions accept modules', async () => {
    await entitle(admin, teacher);
    const { course, versionId, modules } = await teacherCourseWithModules();
    expect(modules.map((m) => m.sequenceOrder)).toEqual([1, 2, 3]);
    store.publishVersion(versionId);
    expect(
      await code(courses.createModule(teacher, course.id, versionId, { title: 'late' }, ctx)),
    ).toBe('409 VERSION_NOT_EDITABLE');
  });

  it('Learners and Admins cannot create courses', async () => {
    expect(await code(courses.create(learner, { title: 'x' }, ctx))).toBe('403 FORBIDDEN');
    expect(await code(courses.create(admin, { title: 'x' }, ctx))).toBe('403 FORBIDDEN');
  });

  it('rejects a duplicate course code', async () => {
    await entitle(admin, teacher);
    await courses.create(teacher, { title: 'A', courseCode: 'RESPECT-101' }, ctx);
    expect(
      await code(courses.create(teacher, { title: 'B', courseCode: 'RESPECT-101' }, ctx)),
    ).toBe('409 COURSE_CODE_TAKEN');
  });
});

describe('Teacher → Course Creator delegation', () => {
  beforeEach(async () => {
    await entitle(admin, teacher);
  });

  it('grants entire-course access; the creator sees the course and every module', async () => {
    const { course, versionId, modules } = await teacherCourseWithModules();
    const view = await access.grantPermission(
      teacher,
      course.id,
      creator.id,
      { ...flags, scopeType: 'ENTIRE_COURSE' },
      ctx,
    );
    expect(view).toMatchObject({
      status: 'ACTIVE',
      scopeType: 'ENTIRE_COURSE',
      creator: { id: creator.id },
    });
    expect((await courses.get(creator, course.id)).access.relation).toBe('DELEGATED');
    const version = await courses.getVersion(creator, course.id, versionId);
    expect(version.modules).toHaveLength(modules.length);
    expect(version.restricted).toBe(false);
  });

  it('selected-module access shows only the selected modules', async () => {
    const { course, versionId, modules } = await teacherCourseWithModules();
    await access.grantPermission(
      teacher,
      course.id,
      creator.id,
      {
        ...flags,
        scopeType: 'SELECTED_MODULES',
        courseVersionId: versionId,
        moduleIds: [modules[1]!.id],
      },
      ctx,
    );
    const version = await courses.getVersion(creator, course.id, versionId);
    expect(version.modules.map((m) => m.title)).toEqual(['Module 2']);
    expect(version.restricted).toBe(true);
  });

  it('a newly created module is not added to a selected-modules grant', async () => {
    const { course, versionId, modules } = await teacherCourseWithModules();
    await access.grantPermission(
      teacher,
      course.id,
      creator.id,
      {
        ...flags,
        scopeType: 'SELECTED_MODULES',
        courseVersionId: versionId,
        moduleIds: [modules[0]!.id],
      },
      ctx,
    );
    await courses.createModule(teacher, course.id, versionId, { title: 'Module 4' }, ctx);
    const version = await courses.getVersion(creator, course.id, versionId);
    expect(version.modules.map((m) => m.title)).toEqual(['Module 1']);
  });

  it('rejects modules of another course and empty or ambiguous scopes (422), changing nothing', async () => {
    const { course, versionId } = await teacherCourseWithModules();
    const other = await teacherCourseWithModules(teacher, 1);
    const before = store.state.permissions.length;
    for (const [input, expected] of [
      [
        {
          scopeType: 'SELECTED_MODULES',
          courseVersionId: versionId,
          moduleIds: [other.modules[0]!.id],
        },
        '422 INVALID_SCOPE',
      ],
      [
        {
          scopeType: 'SELECTED_MODULES',
          courseVersionId: other.versionId,
          moduleIds: [other.modules[0]!.id],
        },
        '422 INVALID_SCOPE',
      ],
      [
        { scopeType: 'SELECTED_MODULES', courseVersionId: versionId, moduleIds: [] },
        '422 INVALID_SCOPE',
      ],
      [{ scopeType: 'ENTIRE_COURSE', moduleIds: [other.modules[0]!.id] }, '422 INVALID_SCOPE'],
    ] as const) {
      expect(
        await code(
          access.grantPermission(
            teacher,
            course.id,
            creator.id,
            { ...flags, ...input, moduleIds: [...(input.moduleIds ?? [])] },
            ctx,
          ),
        ),
      ).toBe(expected);
    }
    expect(store.state.permissions.length).toBe(before);
  });

  it('recipient must be an active Course Creator', async () => {
    const { course } = await teacherCourseWithModules();
    for (const recipient of [learner, teacher2, admin]) {
      expect(
        await code(
          access.grantPermission(
            teacher,
            course.id,
            recipient.id,
            { ...flags, scopeType: 'ENTIRE_COURSE' },
            ctx,
          ),
        ),
      ).toBe('422 RECIPIENT_NOT_ELIGIBLE');
    }
  });

  it('a Teacher cannot grant permissions on another owner’s course (404, audited)', async () => {
    await entitle(admin, teacher2);
    const { course } = await teacherCourseWithModules(teacher2);
    expect(
      await code(
        access.grantPermission(
          teacher,
          course.id,
          creator.id,
          { ...flags, scopeType: 'ENTIRE_COURSE' },
          ctx,
        ),
      ),
    ).toBe('404 NOT_FOUND');
    expect(store.state.audit.at(-1)).toMatchObject({ action: 'authz.denied', actorId: teacher.id });
  });

  it('prevents duplicate active grants (409) and updates by superseding, keeping history', async () => {
    const { course, versionId, modules } = await teacherCourseWithModules();
    const first = await access.grantPermission(
      teacher,
      course.id,
      creator.id,
      { ...flags, scopeType: 'ENTIRE_COURSE' },
      ctx,
    );
    expect(
      await code(
        access.grantPermission(
          teacher,
          course.id,
          creator.id,
          { ...flags, scopeType: 'ENTIRE_COURSE' },
          ctx,
        ),
      ),
    ).toBe('409 PERMISSION_EXISTS');
    const updated = await access.updatePermission(
      teacher,
      first.id,
      {
        ...flags,
        canEditQuizzes: true,
        scopeType: 'SELECTED_MODULES',
        courseVersionId: versionId,
        moduleIds: [modules[2]!.id],
      },
      ctx,
    );
    expect(updated).toMatchObject({
      supersedesId: first.id,
      scopeType: 'SELECTED_MODULES',
      canEditQuizzes: true,
    });
    const history = await access.listCoursePermissions(teacher, course.id, true);
    expect(history.map((p) => [p.status, p.revocationReason])).toEqual([
      ['ACTIVE', null],
      ['REVOKED', 'SUPERSEDED'],
    ]);
  });

  it('revocation takes effect on the next request', async () => {
    const { course, versionId } = await teacherCourseWithModules();
    const grant = await access.grantPermission(
      teacher,
      course.id,
      creator.id,
      { ...flags, scopeType: 'ENTIRE_COURSE' },
      ctx,
    );
    expect(await code(courses.getVersion(creator, course.id, versionId))).toBe('OK');
    await access.revokePermission(teacher, grant.id, 'project finished', ctx);
    expect(await code(courses.get(creator, course.id))).toBe('404 NOT_FOUND');
    expect(await access.myDelegatedAccess(creator)).toEqual([]);
  });

  it('the owner Teacher can revoke even after their own entitlement was revoked', async () => {
    const { course } = await teacherCourseWithModules();
    const grant = await access.grantPermission(
      teacher,
      course.id,
      creator.id,
      { ...flags, scopeType: 'ENTIRE_COURSE' },
      ctx,
    );
    const ent = store.state.entitlements.find((e) => e.userId === teacher.id)!;
    await access.revokeEntitlement(admin, ent.id, 'lapsed', ctx);
    expect(await code(access.revokePermission(teacher, grant.id, 'cleanup', ctx))).toBe('OK');
  });

  it('a delegated creator cannot grant, publish-structure or manage the course', async () => {
    const { course, versionId } = await teacherCourseWithModules();
    await access.grantPermission(
      teacher,
      course.id,
      creator.id,
      { ...flags, scopeType: 'ENTIRE_COURSE' },
      ctx,
    );
    expect(
      await code(
        access.grantPermission(
          creator,
          course.id,
          creator2.id,
          { ...flags, scopeType: 'ENTIRE_COURSE' },
          ctx,
        ),
      ),
    ).toBe('403 FORBIDDEN');
    expect(
      await code(courses.createModule(creator, course.id, versionId, { title: 'x' }, ctx)),
    ).toBe('403 FORBIDDEN');
    expect(await code(access.listCoursePermissions(creator, course.id, false))).toBe(
      '403 FORBIDDEN',
    );
  });

  it('a delegated creator cannot access unrelated courses', async () => {
    await entitle(admin, teacher2);
    const mine = await teacherCourseWithModules();
    const other = await teacherCourseWithModules(teacher2);
    await access.grantPermission(
      teacher,
      mine.course.id,
      creator.id,
      { ...flags, scopeType: 'ENTIRE_COURSE' },
      ctx,
    );
    expect(await code(courses.get(creator, other.course.id))).toBe('404 NOT_FOUND');
  });

  it('Teacher lists grants across own courses; creators list theirs', async () => {
    const { course } = await teacherCourseWithModules();
    await access.grantPermission(
      teacher,
      course.id,
      creator.id,
      { ...flags, scopeType: 'ENTIRE_COURSE' },
      ctx,
    );
    expect((await access.grantedByMe(teacher)).map((p) => p.creator?.id)).toEqual([creator.id]);
    expect((await access.myDelegatedAccess(creator)).map((p) => p.courseTitle)).toEqual([
      'Respect at Work',
    ]);
    expect(await code(access.myDelegatedAccess(teacher))).toBe('403 FORBIDDEN');
  });

  it('a failed transaction leaves no partial permission change', async () => {
    const { course } = await teacherCourseWithModules();
    const grant = await access.grantPermission(
      teacher,
      course.id,
      creator.id,
      { ...flags, scopeType: 'ENTIRE_COURSE' },
      ctx,
    );
    const auditBefore = store.state.audit.length;
    store.failNextCommit = true;
    expect(
      await code(
        access.updatePermission(
          teacher,
          grant.id,
          { ...flags, canEditQuizzes: true, scopeType: 'ENTIRE_COURSE' },
          ctx,
        ),
      ),
    ).toBe('undefined undefined');
    const rows = store.state.permissions.filter((p) => p.creatorId === creator.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.revokedAt).toBeNull();
    expect(store.state.audit.length).toBe(auditBefore);
  });
});

describe('Independent Course Creator', () => {
  it('with an active entitlement creates and manages own courses without Teacher approval', async () => {
    await entitle(admin, creator);
    const course = await courses.create(creator, { title: 'Indie' }, ctx);
    expect(course.access.actions).toEqual(
      expect.arrayContaining([
        'course.update',
        'course.publish',
        'course.archive',
        'module.create',
      ]),
    );
    expect(course.access.actions).not.toContain('content.review');
    expect(course.access.actions).not.toContain('delegation.manage');
  });

  it('cannot manage another owner’s course', async () => {
    await entitle(admin, creator);
    await entitle(admin, teacher);
    const { course, versionId } = await teacherCourseWithModules();
    expect(await code(courses.get(creator, course.id))).toBe('404 NOT_FOUND');
    expect(
      await code(courses.createModule(creator, course.id, versionId, { title: 'x' }, ctx)),
    ).toBe('404 NOT_FOUND');
  });

  it('both access mechanisms coexist; revoking one does not revoke the other', async () => {
    await entitle(admin, teacher);
    const ent = await entitle(admin, creator);
    const own = await courses.create(creator, { title: 'Indie' }, ctx);
    const { course: teacherCourse } = await teacherCourseWithModules();
    const grant = await access.grantPermission(
      teacher,
      teacherCourse.id,
      creator.id,
      { ...flags, scopeType: 'ENTIRE_COURSE' },
      ctx,
    );

    const perms = await access.myPermissions(creator);
    expect(perms).toMatchObject({
      independentAccess: true,
      delegatedCourseCount: 1,
      ownedCourseCount: 1,
    });

    // Revoke independent access → delegated access remains.
    await access.revokeEntitlement(admin, ent.id, 'subscription ended', ctx);
    expect(await code(courses.get(creator, teacherCourse.id))).toBe('OK');
    expect((await courses.get(creator, own.id)).access.actions).not.toContain('course.update');
    expect(store.state.permissions.find((p) => p.id === grant.id)!.revokedAt).toBeNull();

    // Re-entitle, then revoke delegated access → independent access remains.
    await entitle(admin, creator);
    await access.revokePermission(teacher, grant.id, 'done', ctx);
    expect(await code(courses.get(creator, teacherCourse.id))).toBe('404 NOT_FOUND');
    expect((await courses.get(creator, own.id)).access.actions).toContain('course.update');
  });
});

describe('role changes and revocation', () => {
  it('leaving COURSE_CREATOR revokes grants and open entitlements; restoring the role restores nothing', async () => {
    await entitle(admin, teacher);
    await entitle(admin, creator);
    const { course } = await teacherCourseWithModules();
    await access.grantPermission(
      teacher,
      course.id,
      creator.id,
      { ...flags, scopeType: 'ENTIRE_COURSE' },
      ctx,
    );

    await store.transaction((tx) =>
      revokeAccessOnRoleChange(
        tx,
        {
          userId: creator.id,
          actorId: admin.id,
          fromRole: 'COURSE_CREATOR',
          toRole: 'LEARNER',
          reason: 'x',
        },
        clock,
      ),
    );
    creator.role = 'LEARNER';
    expect(store.state.permissions.every((p) => p.revokedAt !== null)).toBe(true);
    expect(store.state.entitlements.find((e) => e.userId === creator.id)!.status).toBe('REVOKED');

    creator.role = 'COURSE_CREATOR';
    expect(await code(courses.get(creator, course.id))).toBe('404 NOT_FOUND');
    expect((await access.myPermissions(creator)).entitlement.effective).toBe(false);
  });

  it('leaving TEACHER revokes the grants the Teacher issued and their entitlement', async () => {
    await entitle(admin, teacher);
    const { course } = await teacherCourseWithModules();
    await access.grantPermission(
      teacher,
      course.id,
      creator.id,
      { ...flags, scopeType: 'ENTIRE_COURSE' },
      ctx,
    );
    await store.transaction((tx) =>
      revokeAccessOnRoleChange(
        tx,
        {
          userId: teacher.id,
          actorId: admin.id,
          fromRole: 'TEACHER',
          toRole: 'LEARNER',
          reason: 'x',
        },
        clock,
      ),
    );
    expect(store.state.permissions[0]!.revokedAt).not.toBeNull();
    expect(store.state.entitlements[0]!.status).toBe('REVOKED');
  });

  it('a deactivated owner or delegate is denied without revoking anything', async () => {
    await entitle(admin, teacher);
    const { course } = await teacherCourseWithModules();
    await access.grantPermission(
      teacher,
      course.id,
      creator.id,
      { ...flags, scopeType: 'ENTIRE_COURSE' },
      ctx,
    );
    creator.isActive = false;
    expect(await code(courses.get(creator, course.id))).toBe('403 FORBIDDEN');
    creator.isActive = true;
    expect(await code(courses.get(creator, course.id))).toBe('OK');
  });
});

describe('Learner', () => {
  it('cannot create, delegate or view course management data', async () => {
    await entitle(admin, teacher);
    const { course } = await teacherCourseWithModules();
    expect(await code(courses.create(learner, { title: 'x' }, ctx))).toBe('403 FORBIDDEN');
    expect(await code(courses.get(learner, course.id))).toBe('404 NOT_FOUND');
    expect(await code(access.courseCreatorDirectory(learner, undefined, 10))).toBe('403 FORBIDDEN');
    expect(
      await code(
        access.grantPermission(
          learner,
          course.id,
          creator.id,
          { ...flags, scopeType: 'ENTIRE_COURSE' },
          ctx,
        ),
      ),
    ).toBe('404 NOT_FOUND');
    // Only self-service: their own assigned courses and notifications (SCRUM-20).
    expect((await access.myPermissions(learner)).capabilities).toEqual([
      'enrolment.list_own',
      'notification.list_own',
    ]);
  });
});

describe('development-only entitlement activation', () => {
  it('is refused in production and never creates anything there', async () => {
    const { createDevelopmentEntitlement, assertDevelopmentFixturesAllowed } =
      await import('../src/modules/access/application/devFixtures.js');
    expect(() => assertDevelopmentFixturesAllowed('production')).toThrow(/disabled in production/);
    expect(() => assertDevelopmentFixturesAllowed('development')).not.toThrow();
    await expect(
      createDevelopmentEntitlement(store, clock, {
        nodeEnv: 'production',
        userId: teacher.id,
        canPublishCourse: true,
        days: 30,
        operator: 'cli:test',
        reason: 'should never run',
      }),
    ).rejects.toThrow(/disabled in production/);
    expect(store.state.entitlements).toEqual([]);
  });

  it('in development creates an ACTIVE DEVELOPMENT_FIXTURE entitlement (not a payment), audited', async () => {
    const { createDevelopmentEntitlement } =
      await import('../src/modules/access/application/devFixtures.js');
    const e = await createDevelopmentEntitlement(store, clock, {
      nodeEnv: 'development',
      userId: creator.id,
      canPublishCourse: false,
      days: 7,
      operator: 'cli:test',
      reason: 'local testing',
    });
    expect(e).toMatchObject({ status: 'ACTIVE', source: 'DEVELOPMENT_FIXTURE', grantedById: null });
    expect(store.state.audit.map((a) => a.action)).toEqual([
      'entitlement.granted',
      'entitlement.activated',
    ]);
    expect(await code(courses.create(creator, { title: 'Local' }, ctx))).toBe('OK');
  });

  it('frontend payment claims cannot activate an entitlement: there is no such input', async () => {
    const pending = await entitle(admin, teacher, { activate: false });
    // A Teacher cannot activate their own entitlement, whatever they claim.
    expect(await code(access.activateEntitlement(teacher, pending.id, 'I have paid', ctx))).toBe(
      '403 FORBIDDEN',
    );
    expect(store.state.entitlements[0]!.status).toBe('PENDING');
  });
});
