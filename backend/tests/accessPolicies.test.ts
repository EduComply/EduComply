/**
 * Phase 2 — central authorization policies, entitlement evaluation and delegation scope rules
 * (pure domain; no database). Future publishing, enrolment and content-review rules are tested
 * here at policy level only: those business modules are not implemented yet.
 */
import { describe, expect, it } from 'vitest';
import {
  DELEGATION_ERROR_TEXT,
  validateDelegation,
  type DelegationError,
} from '../src/modules/access/domain/delegation.js';
import {
  currentEntitlement,
  evaluateEntitlement,
  isDueForExpiry,
  validateEntitlementTerms,
  type EntitlementRecord,
} from '../src/modules/access/domain/entitlements.js';
import {
  authorizeCourse,
  authorizeSystem,
  courseCapabilities,
  systemCapabilities,
  type Actor,
  type CourseScope,
  type DelegationScope,
} from '../src/modules/access/domain/policies.js';
import type { StoredRoleName } from '../src/modules/users/domain/roles.js';

const NOW = new Date('2026-12-05T10:00:00.000Z');
const DAY = 86_400_000;
const at = (offsetDays: number) => new Date(NOW.getTime() + offsetDays * DAY);

function entitlement(over: Partial<EntitlementRecord> = {}): EntitlementRecord {
  return {
    id: 'ent-1',
    userId: 'u',
    status: 'ACTIVE',
    source: 'ADMIN_AUTHORIZATION',
    canCreateCourse: true,
    canPublishCourse: true,
    validFrom: at(-1),
    expiresAt: at(30),
    grantedAt: at(-1),
    grantedById: 'admin',
    grantReason: 'test',
    activatedAt: at(-1),
    activatedById: 'admin',
    revokedAt: null,
    revokedById: null,
    revocationReason: null,
    ...over,
  };
}

function actor(
  id: string,
  role: StoredRoleName,
  ent: EntitlementRecord | null = null,
  isActive = true,
): Actor {
  return { id, role, isActive, entitlement: evaluateEntitlement(ent, { role, isActive }, NOW) };
}

const teacher = actor('teacher', 'TEACHER', entitlement({ userId: 'teacher' }));
const teacherNoEnt = actor('teacher', 'TEACHER');
const otherTeacher = actor('teacher-2', 'TEACHER', entitlement({ userId: 'teacher-2' }));
const independent = actor('indep', 'COURSE_CREATOR', entitlement({ userId: 'indep' }));
const delegate = actor('creator', 'COURSE_CREATOR');
const learner = actor('learner', 'LEARNER');
const admin = actor('admin', 'ADMIN');

const teacherCourse: CourseScope = {
  id: 'course-t',
  ownerId: 'teacher',
  ownerRole: 'TEACHER',
  status: 'DRAFT',
};
const publishedCourse: CourseScope = { ...teacherCourse, status: 'PUBLISHED' };
const indepCourse: CourseScope = {
  id: 'course-i',
  ownerId: 'indep',
  ownerRole: 'COURSE_CREATOR',
  status: 'DRAFT',
};

const M1 = { id: 'm1', courseVersionId: 'v1' };
const M2 = { id: 'm2', courseVersionId: 'v1' };
const M_V2 = { id: 'm9', courseVersionId: 'v2' };

function grant(over: Partial<DelegationScope> = {}): DelegationScope {
  return {
    id: 'perm-1',
    courseId: 'course-t',
    creatorId: 'creator',
    scopeType: 'ENTIRE_COURSE',
    courseVersionId: null,
    moduleIds: [],
    canView: true,
    canEditVideos: true,
    canEditQuizzes: false,
    canSubmit: true,
    revokedAt: null,
    ...over,
  };
}
const selected = grant({ scopeType: 'SELECTED_MODULES', courseVersionId: 'v1', moduleIds: ['m2'] });

describe('entitlement evaluation (server time, never the stored status alone)', () => {
  it('ACTIVE and inside its validity window authorizes the granted permissions', () => {
    const e = evaluateEntitlement(entitlement(), { role: 'TEACHER', isActive: true }, NOW);
    expect(e).toMatchObject({ state: 'ACTIVE', effective: true, canCreateCourse: true });
  });

  it.each([
    ['PENDING', entitlement({ status: 'PENDING', activatedAt: null }), 'PENDING'],
    ['future-dated', entitlement({ validFrom: at(2) }), 'NOT_YET_VALID'],
    ['stored ACTIVE but past expiresAt', entitlement({ expiresAt: at(-0.001) }), 'EXPIRED'],
    ['expiring exactly now', entitlement({ expiresAt: NOW }), 'EXPIRED'],
    ['EXPIRED', entitlement({ status: 'EXPIRED', expiresAt: at(-1) }), 'EXPIRED'],
    ['REVOKED', entitlement({ status: 'REVOKED', revokedAt: at(-0.5) }), 'REVOKED'],
  ] as const)('%s entitlement grants nothing', (_name, ent, state) => {
    const e = evaluateEntitlement(ent, { role: 'TEACHER', isActive: true }, NOW);
    expect(e).toMatchObject({ state, effective: false, canCreateCourse: false });
  });

  it('a deactivated account or an ineligible role makes a valid entitlement ineffective', () => {
    expect(
      evaluateEntitlement(entitlement(), { role: 'TEACHER', isActive: false }, NOW).state,
    ).toBe('ACCOUNT_INACTIVE');
    expect(evaluateEntitlement(entitlement(), { role: 'LEARNER', isActive: true }, NOW).state).toBe(
      'ROLE_NOT_ELIGIBLE',
    );
    expect(
      evaluateEntitlement(entitlement(), { role: 'ADMIN', isActive: true }, NOW).effective,
    ).toBe(false);
  });

  it('publishing requires creation as well', () => {
    const e = evaluateEntitlement(
      entitlement({ canCreateCourse: false, canPublishCourse: true }),
      { role: 'TEACHER', isActive: true },
      NOW,
    );
    expect(e.canPublishCourse).toBe(false);
  });

  it('the open entitlement decides; otherwise the newest historical one is shown', () => {
    const old = entitlement({
      id: 'old',
      status: 'REVOKED',
      revokedAt: at(-3),
      grantedAt: at(-10),
    });
    const open = entitlement({ id: 'open', status: 'PENDING', grantedAt: at(-2) });
    expect(currentEntitlement([old, open])?.id).toBe('open');
    expect(currentEntitlement([old])?.id).toBe('old');
    expect(currentEntitlement([])).toBeNull();
  });

  it('marks an ACTIVE entitlement past its expiry as due for EXPIRED', () => {
    expect(isDueForExpiry(entitlement({ expiresAt: at(-1) }), NOW)).toBe(true);
    expect(isDueForExpiry(entitlement(), NOW)).toBe(false);
    expect(isDueForExpiry(entitlement({ expiresAt: null }), NOW)).toBe(false);
  });

  it('validates new entitlement terms', () => {
    const base = {
      canCreateCourse: true,
      canPublishCourse: true,
      validFrom: NOW,
      expiresAt: at(10),
    };
    expect(validateEntitlementTerms(base, NOW)).toBeNull();
    expect(
      validateEntitlementTerms({ ...base, canCreateCourse: false, canPublishCourse: false }, NOW),
    ).toBe('NOTHING_GRANTED');
    expect(validateEntitlementTerms({ ...base, canCreateCourse: false }, NOW)).toBe(
      'PUBLISH_REQUIRES_CREATE',
    );
    expect(validateEntitlementTerms({ ...base, expiresAt: at(-1), validFrom: at(-2) }, NOW)).toBe(
      'EXPIRY_IN_PAST',
    );
    expect(validateEntitlementTerms({ ...base, validFrom: at(5), expiresAt: at(4) }, NOW)).toBe(
      'EXPIRY_BEFORE_START',
    );
  });
});

describe('system-level policies (Admin, deny by default)', () => {
  it('only ADMIN manages users, roles, accounts and entitlements', () => {
    for (const action of [
      'user.manage',
      'role.manage',
      'account.manage',
      'entitlement.manage',
    ] as const) {
      expect(authorizeSystem(admin, action).allowed).toBe(true);
      for (const other of [teacher, independent, delegate, learner]) {
        expect(authorizeSystem(other, action)).toMatchObject({ allowed: false, status: 403 });
      }
    }
  });

  it('Admin is prepared for payments, compliance, monitoring and certificates', () => {
    for (const action of [
      'payment.manage',
      'payment.verify',
      'report.compliance',
      'monitoring.review',
      'certificate.manage',
      'audit.view',
    ] as const) {
      expect(authorizeSystem(admin, action).allowed).toBe(true);
      expect(authorizeSystem(teacher, action).allowed).toBe(false);
    }
  });

  it('Admin does not automatically receive course authoring', () => {
    expect(authorizeSystem(admin, 'course.create')).toMatchObject({
      allowed: false,
      reason: 'ROLE_NOT_ALLOWED',
    });
    expect(authorizeCourse(admin, 'course.view', { course: teacherCourse })).toMatchObject({
      allowed: false,
      status: 404,
    });
  });

  it('course creation needs an eligible role and an effective entitlement', () => {
    expect(authorizeSystem(teacher, 'course.create').allowed).toBe(true);
    expect(authorizeSystem(independent, 'course.create').allowed).toBe(true);
    expect(authorizeSystem(teacherNoEnt, 'course.create')).toMatchObject({
      reason: 'ENTITLEMENT_REQUIRED',
    });
    expect(authorizeSystem(delegate, 'course.create')).toMatchObject({
      reason: 'ENTITLEMENT_REQUIRED',
    });
    expect(authorizeSystem(learner, 'course.create')).toMatchObject({ reason: 'ROLE_NOT_ALLOWED' });
  });

  it('an inactive account is denied everything', () => {
    const inactive = actor('teacher', 'TEACHER', entitlement(), false);
    expect(authorizeSystem(inactive, 'course.list_owned')).toMatchObject({
      reason: 'ACCOUNT_INACTIVE',
    });
    expect(authorizeCourse(inactive, 'course.view', { course: teacherCourse })).toMatchObject({
      reason: 'ACCOUNT_INACTIVE',
    });
    expect(systemCapabilities(inactive)).toEqual([]);
  });

  it('learners hold no authoring, delegation or management capability', () => {
    // Only self-service: their own assigned courses and notifications (SCRUM-20).
    expect(systemCapabilities(learner)).toEqual(['enrolment.list_own', 'notification.list_own']);
  });
});

describe('Teacher (owner) policies', () => {
  it('manages, publishes and delegates their own course with an entitlement', () => {
    const caps = courseCapabilities(teacher, { course: teacherCourse });
    expect(caps).toEqual(
      expect.arrayContaining([
        'course.view',
        'course.update',
        'course.publish',
        'version.create',
        'module.create',
        'delegation.manage',
        'delegation.revoke',
        'content.review',
        'learner.progress.view',
      ]),
    );
  });

  it('cannot see or touch another owner’s course (404, no disclosure)', () => {
    for (const action of [
      'course.view',
      'course.update',
      'delegation.manage',
      'learner.progress.view',
    ] as const) {
      expect(authorizeCourse(otherTeacher, action, { course: teacherCourse })).toMatchObject({
        allowed: false,
        status: 404,
      });
    }
  });

  it('without an entitlement keeps read access and can still revoke, but cannot author', () => {
    expect(authorizeCourse(teacherNoEnt, 'course.view', { course: teacherCourse }).allowed).toBe(
      true,
    );
    expect(
      authorizeCourse(teacherNoEnt, 'delegation.revoke', { course: teacherCourse }).allowed,
    ).toBe(true);
    expect(authorizeCourse(teacherNoEnt, 'module.create', { course: teacherCourse })).toMatchObject(
      {
        status: 403,
        reason: 'ENTITLEMENT_REQUIRED',
      },
    );
    expect(
      authorizeCourse(teacherNoEnt, 'delegation.manage', { course: teacherCourse }),
    ).toMatchObject({
      reason: 'ENTITLEMENT_REQUIRED',
    });
  });

  it('publishing needs the publish permission of the entitlement', () => {
    const createOnly = actor('teacher', 'TEACHER', entitlement({ canPublishCourse: false }));
    expect(authorizeCourse(createOnly, 'course.publish', { course: teacherCourse })).toMatchObject({
      reason: 'PUBLISH_ENTITLEMENT_REQUIRED',
    });
    expect(authorizeCourse(createOnly, 'course.update', { course: teacherCourse }).allowed).toBe(
      true,
    );
  });

  it('assigns learners only to their own published course', () => {
    expect(authorizeCourse(teacher, 'learner.assign', { course: teacherCourse })).toMatchObject({
      reason: 'COURSE_NOT_PUBLISHED',
    });
    expect(authorizeCourse(teacher, 'learner.assign', { course: publishedCourse }).allowed).toBe(
      true,
    );
    expect(
      authorizeCourse(otherTeacher, 'learner.assign', { course: publishedCourse }),
    ).toMatchObject({ status: 404 });
  });

  it('an archived course is read-only', () => {
    const archived = { ...teacherCourse, status: 'ARCHIVED' as const };
    expect(authorizeCourse(teacher, 'course.view', { course: archived }).allowed).toBe(true);
    expect(authorizeCourse(teacher, 'module.create', { course: archived })).toMatchObject({
      reason: 'COURSE_ARCHIVED',
    });
  });

  it('a former Teacher (role changed) loses ownership rights immediately', () => {
    const demoted = actor('teacher', 'LEARNER', entitlement());
    expect(authorizeCourse(demoted, 'course.view', { course: teacherCourse })).toMatchObject({
      status: 404,
    });
  });
});

describe('Teacher-delegated Course Creator policies', () => {
  it('entire-course scope: view and the granted content actions on every module', () => {
    const r = { course: teacherCourse, delegation: grant(), module: M_V2 };
    expect(authorizeCourse(delegate, 'course.view', r)).toMatchObject({
      allowed: true,
      relation: 'DELEGATED',
    });
    expect(authorizeCourse(delegate, 'module.view', r).allowed).toBe(true);
    expect(authorizeCourse(delegate, 'content.edit_videos', r).allowed).toBe(true);
    expect(authorizeCourse(delegate, 'content.submit', r).allowed).toBe(true);
    expect(authorizeCourse(delegate, 'content.edit_quizzes', r)).toMatchObject({
      status: 403,
      reason: 'DELEGATE_NOT_PERMITTED',
    });
  });

  it('selected-modules scope: only the listed modules of the pinned version', () => {
    const r = (module: { id: string; courseVersionId: string }) => ({
      course: teacherCourse,
      delegation: selected,
      module,
    });
    expect(authorizeCourse(delegate, 'module.view', r(M2)).allowed).toBe(true);
    expect(authorizeCourse(delegate, 'module.view', r(M1))).toMatchObject({ status: 404 });
    // A module of a new version is not covered (no silent transfer to new versions).
    expect(authorizeCourse(delegate, 'module.view', r(M_V2))).toMatchObject({ status: 404 });
    expect(authorizeCourse(delegate, 'content.edit_videos', r(M1))).toMatchObject({ status: 404 });
  });

  it('never publishes, restructures, delegates, reviews, assigns or sees learner data', () => {
    const r = { course: publishedCourse, delegation: grant() };
    for (const action of [
      'course.publish',
      'course.update',
      'course.archive',
      'version.create',
      'module.create',
      'delegation.manage',
      'delegation.view',
      'content.review',
      'learner.assign',
      'learner.progress.view',
    ] as const) {
      expect(authorizeCourse(delegate, action, r)).toMatchObject({ allowed: false, status: 403 });
    }
  });

  it('has no access to unrelated courses (404)', () => {
    expect(
      authorizeCourse(delegate, 'course.view', { course: indepCourse, delegation: null }),
    ).toMatchObject({ status: 404 });
    // A grant for another course never applies.
    expect(
      authorizeCourse(delegate, 'course.view', { course: indepCourse, delegation: grant() }),
    ).toMatchObject({ status: 404 });
    // Another creator's grant never applies.
    expect(
      authorizeCourse(actor('creator-2', 'COURSE_CREATOR'), 'course.view', {
        course: teacherCourse,
        delegation: grant(),
      }),
    ).toMatchObject({ status: 404 });
  });

  it('a revoked grant, an archived course or a lost role ends access on the next request', () => {
    const revoked = grant({ revokedAt: NOW });
    expect(
      authorizeCourse(delegate, 'course.view', { course: teacherCourse, delegation: revoked }),
    ).toMatchObject({ status: 404 });
    expect(
      authorizeCourse(delegate, 'course.view', {
        course: { ...teacherCourse, status: 'ARCHIVED' },
        delegation: grant(),
      }),
    ).toMatchObject({ status: 404 });
    expect(
      authorizeCourse(actor('creator', 'LEARNER'), 'course.view', {
        course: teacherCourse,
        delegation: grant(),
      }),
    ).toMatchObject({ status: 404 });
  });

  it('a grant stops working as soon as the course owner is no longer a TEACHER', () => {
    // Defence in depth for a role change that races a grant (review finding F-01): even if an
    // active row survives, it never outlives the grantor's TEACHER role.
    for (const ownerRole of ['LEARNER', 'COURSE_CREATOR', 'ADMIN', null] as const) {
      expect(
        authorizeCourse(delegate, 'content.edit_videos', {
          course: { ...teacherCourse, ownerRole },
          delegation: grant(),
          module: M1,
        }),
      ).toMatchObject({ allowed: false, status: 404 });
    }
  });

  it('module actions without a module are refused', () => {
    expect(
      authorizeCourse(delegate, 'content.edit_videos', {
        course: teacherCourse,
        delegation: grant(),
      }),
    ).toMatchObject({ status: 403, reason: 'MODULE_REQUIRED' });
  });
});

describe('Independent (Admin-authorized) Course Creator policies', () => {
  it('creates, manages, publishes, archives and assigns learners on own courses', () => {
    expect(authorizeSystem(independent, 'course.create').allowed).toBe(true);
    for (const action of [
      'course.update',
      'course.publish',
      'course.archive',
      'module.create',
    ] as const) {
      expect(authorizeCourse(independent, action, { course: indepCourse }).allowed).toBe(true);
    }
    expect(
      authorizeCourse(independent, 'learner.assign', {
        course: { ...indepCourse, status: 'PUBLISHED' },
      }).allowed,
    ).toBe(true);
    expect(
      authorizeCourse(independent, 'learner.progress.view', { course: indepCourse }).allowed,
    ).toBe(true);
  });

  it('needs no Teacher review and cannot delegate to other creators', () => {
    expect(authorizeCourse(independent, 'content.review', { course: indepCourse }).allowed).toBe(
      false,
    );
    expect(
      authorizeCourse(independent, 'delegation.manage', { course: indepCourse }),
    ).toMatchObject({
      reason: 'INDEPENDENT_CREATOR_CANNOT_DELEGATE',
    });
  });

  it('cannot manage another owner’s course', () => {
    expect(authorizeCourse(independent, 'course.update', { course: teacherCourse })).toMatchObject({
      status: 404,
    });
  });

  it('both mechanisms coexist and are independent', () => {
    // Independent access on own course + delegated access on a Teacher's course.
    const both = actor('indep', 'COURSE_CREATOR', entitlement({ userId: 'indep' }));
    const delegated = grant({ creatorId: 'indep' });
    expect(authorizeCourse(both, 'course.update', { course: indepCourse }).allowed).toBe(true);
    expect(
      authorizeCourse(both, 'content.edit_videos', {
        course: teacherCourse,
        delegation: delegated,
        module: M1,
      }).allowed,
    ).toBe(true);
    // The entitlement gives no extra rights on the Teacher's course.
    expect(
      authorizeCourse(both, 'course.publish', { course: teacherCourse, delegation: delegated }),
    ).toMatchObject({ status: 403 });

    // Revoking independent access keeps the delegated access …
    const noEnt = actor(
      'indep',
      'COURSE_CREATOR',
      entitlement({ status: 'REVOKED', revokedAt: NOW }),
    );
    expect(authorizeCourse(noEnt, 'course.update', { course: indepCourse }).allowed).toBe(false);
    expect(
      authorizeCourse(noEnt, 'content.edit_videos', {
        course: teacherCourse,
        delegation: delegated,
        module: M1,
      }).allowed,
    ).toBe(true);
    // … and revoking the delegated access keeps the independent access.
    expect(
      authorizeCourse(both, 'course.view', { course: teacherCourse, delegation: null }),
    ).toMatchObject({ status: 404 });
    expect(authorizeCourse(both, 'course.update', { course: indepCourse }).allowed).toBe(true);
  });
});

describe('Learner policies', () => {
  it('cannot create, publish, delegate or manage anything', () => {
    expect(authorizeSystem(learner, 'course.create').allowed).toBe(false);
    expect(authorizeSystem(learner, 'entitlement.manage').allowed).toBe(false);
    expect(authorizeCourse(learner, 'course.publish', { course: teacherCourse })).toMatchObject({
      status: 404,
    });
  });
});

describe('delegation scope validation', () => {
  const versions = ['v1', 'v2'];
  const modules = [M1, M2, M_V2];
  const flags = { canView: true, canEditVideos: false, canEditQuizzes: true, canSubmit: false };

  it('accepts an entire-course scope without modules or version', () => {
    expect(validateDelegation({ ...flags, scopeType: 'ENTIRE_COURSE' }, versions, [])).toEqual({
      ok: true,
      scope: { scopeType: 'ENTIRE_COURSE', courseVersionId: null, moduleIds: [] },
    });
  });

  it('accepts selected modules of one version of the course', () => {
    const r = validateDelegation(
      { ...flags, scopeType: 'SELECTED_MODULES', courseVersionId: 'v1', moduleIds: ['m1', 'm2'] },
      versions,
      modules,
    );
    expect(r).toMatchObject({
      ok: true,
      scope: { moduleIds: ['m1', 'm2'], courseVersionId: 'v1' },
    });
  });

  it.each([
    [{ scopeType: 'SELECTED_MODULES', courseVersionId: 'v1', moduleIds: [] }, 'MODULES_REQUIRED'],
    [{ scopeType: 'SELECTED_MODULES', moduleIds: ['m1'] }, 'VERSION_REQUIRED'],
    [
      { scopeType: 'SELECTED_MODULES', courseVersionId: 'v1', moduleIds: ['m1', 'm1'] },
      'DUPLICATE_MODULES',
    ],
    [
      { scopeType: 'SELECTED_MODULES', courseVersionId: 'vX', moduleIds: ['m1'] },
      'VERSION_NOT_IN_COURSE',
    ],
    [
      { scopeType: 'SELECTED_MODULES', courseVersionId: 'v1', moduleIds: ['other-course-module'] },
      'MODULE_NOT_IN_COURSE',
    ],
    [
      { scopeType: 'SELECTED_MODULES', courseVersionId: 'v1', moduleIds: ['m1', 'm9'] },
      'MODULE_NOT_IN_VERSION',
    ],
    [{ scopeType: 'ENTIRE_COURSE', moduleIds: ['m1'] }, 'MODULES_NOT_ALLOWED'],
    [{ scopeType: 'ENTIRE_COURSE', courseVersionId: 'v1' }, 'VERSION_NOT_ALLOWED'],
  ] as const)('rejects %j with %s', (request, error: DelegationError) => {
    expect(validateDelegation({ ...flags, ...request }, versions, modules)).toEqual({
      ok: false,
      error,
    });
    expect(DELEGATION_ERROR_TEXT[error]).toBeTruthy();
  });

  it('rejects a grant without view', () => {
    expect(
      validateDelegation({ ...flags, canView: false, scopeType: 'ENTIRE_COURSE' }, versions, []),
    ).toEqual({ ok: false, error: 'VIEW_REQUIRED' });
  });
});
