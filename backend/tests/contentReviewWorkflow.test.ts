/**
 * SCRUM-57 review workflow (pure state machine) and the policies that decide who may submit
 * and review. Persistence and endpoints wait for the SCRUM-17 lesson table (see
 * docs/design/content-review.md).
 */
import { describe, expect, it } from 'vitest';
import { evaluateEntitlement } from '../src/modules/access/domain/entitlements.js';
import {
  authorizeCourse,
  type Actor,
  type CourseScope,
  type DelegationScope,
} from '../src/modules/access/domain/policies.js';
import {
  edit,
  initialReview,
  isPublishable,
  review,
  reviewRequired,
  submit,
  REVIEW_COMMENT_MAX,
  type ReviewableContent,
  type SubmitContext,
  type Transition,
} from '../src/modules/contentReview/domain/reviewWorkflow.js';
import type { StoredRoleName } from '../src/modules/users/domain/roles.js';

const delegated: SubmitContext = { relation: 'DELEGATED', ownerRole: 'TEACHER' };
const teacherOwn: SubmitContext = { relation: 'OWNER', ownerRole: 'TEACHER' };
const independent: SubmitContext = { relation: 'OWNER', ownerRole: 'COURSE_CREATOR' };

function ok(t: Transition): ReviewableContent {
  if (!t.ok) throw new Error(`expected success, got ${t.error.code}`);
  return t.next;
}
const err = (t: Transition) => (t.ok ? null : t.error);

describe('review state machine', () => {
  it('DRAFT → SUBMITTED → APPROVED for delegated work; approval is tied to the revision', () => {
    const draft = initialReview();
    expect(draft).toEqual({
      state: 'DRAFT',
      revision: 1,
      submittedRevision: null,
      approvedRevision: null,
    });
    const submitted = submit(draft, 1, delegated);
    expect(submitted).toMatchObject({ ok: true, outcome: 'SUBMITTED' });
    const approved = review(ok(submitted), 1, 'APPROVE', null);
    expect(approved).toMatchObject({ ok: true, outcome: 'APPROVED' });
    expect(ok(approved)).toEqual({
      state: 'APPROVED',
      revision: 1,
      submittedRevision: 1,
      approvedRevision: 1,
    });
    expect(isPublishable(ok(approved), 'TEACHER')).toBe(true);
  });

  it('SUBMITTED → CHANGES_REQUESTED (comment required) → edit → DRAFT → resubmit', () => {
    const submitted = ok(submit(initialReview(), 1, delegated));
    expect(err(review(submitted, 1, 'REQUEST_CHANGES', null))).toMatchObject({
      status: 422,
      code: 'COMMENT_REQUIRED',
    });
    expect(err(review(submitted, 1, 'REQUEST_CHANGES', '   '))).toMatchObject({
      code: 'COMMENT_REQUIRED',
    });
    const changes = ok(review(submitted, 1, 'REQUEST_CHANGES', 'Trim the intro.'));
    expect(changes.state).toBe('CHANGES_REQUESTED');
    // Resubmitting without changing anything is refused.
    expect(err(submit(changes, 1, delegated))).toMatchObject({ code: 'NOT_SUBMITTABLE' });
    const edited = ok(edit(changes));
    expect(edited).toMatchObject({ state: 'DRAFT', revision: 2 });
    const again = ok(submit(edited, 2, delegated));
    expect(again).toMatchObject({ state: 'SUBMITTED', submittedRevision: 2 });
    expect(ok(review(again, 2, 'APPROVE', 'Good now'))).toMatchObject({
      state: 'APPROVED',
      approvedRevision: 2,
    });
  });

  it('editing approved content returns it to DRAFT and clears the approval', () => {
    const approved = ok(review(ok(submit(initialReview(), 1, delegated)), 1, 'APPROVE', null));
    const edited = ok(edit(approved));
    expect(edited).toEqual({
      state: 'DRAFT',
      revision: 2,
      submittedRevision: 1,
      approvedRevision: null,
    });
    expect(isPublishable(edited, 'TEACHER')).toBe(false);
  });

  it('submitted content is locked until reviewed', () => {
    const submitted = ok(submit(initialReview(), 1, delegated));
    expect(err(edit(submitted))).toMatchObject({ status: 409, code: 'CONTENT_UNDER_REVIEW' });
  });

  it('a stale submit or review (content changed meanwhile) is refused', () => {
    const draft = ok(edit(ok(edit(initialReview())))); // revision 3
    expect(err(submit(draft, 2, delegated))).toMatchObject({ status: 409, code: 'STALE_REVISION' });
    const submitted = ok(submit(draft, 3, delegated));
    expect(err(review(submitted, 2, 'APPROVE', null))).toMatchObject({ code: 'STALE_REVISION' });
    // A row whose revision moved past the submitted one (should never happen: edits are locked)
    // still cannot be approved.
    const drifted: ReviewableContent = { ...submitted, revision: 4 };
    expect(err(review(drifted, 4, 'APPROVE', null))).toMatchObject({ code: 'STALE_REVISION' });
  });

  it('only SUBMITTED content can be reviewed; only DRAFT content can be submitted', () => {
    const draft = initialReview();
    expect(err(review(draft, 1, 'APPROVE', null))).toMatchObject({ code: 'NOT_SUBMITTED' });
    const approved = ok(review(ok(submit(draft, 1, delegated)), 1, 'APPROVE', null));
    expect(err(review(approved, 1, 'APPROVE', null))).toMatchObject({ code: 'NOT_SUBMITTED' });
    expect(err(submit(approved, 1, delegated))).toMatchObject({ code: 'NOT_SUBMITTABLE' });
  });

  it('comments are trimmed and limited', () => {
    const submitted = ok(submit(initialReview(), 1, delegated));
    expect(
      err(review(submitted, 1, 'REQUEST_CHANGES', 'x'.repeat(REVIEW_COMMENT_MAX + 1))),
    ).toMatchObject({ status: 422, code: 'COMMENT_TOO_LONG' });
    expect(review(submitted, 1, 'REQUEST_CHANGES', 'x'.repeat(REVIEW_COMMENT_MAX)).ok).toBe(true);
  });

  it('owners skip review: Independent Creators and the owning Teacher approve on submit', () => {
    expect(reviewRequired(delegated)).toBe(true);
    expect(reviewRequired(teacherOwn)).toBe(false);
    expect(reviewRequired(independent)).toBe(false);
    for (const ctx of [teacherOwn, independent]) {
      const t = submit(initialReview(), 1, ctx);
      expect(t).toMatchObject({ ok: true, outcome: 'APPROVED_WITHOUT_REVIEW' });
      expect(ok(t)).toMatchObject({ state: 'APPROVED', approvedRevision: 1 });
    }
    // Independent Creators' content never blocks publishing.
    expect(isPublishable(initialReview(), 'COURSE_CREATOR')).toBe(true);
    expect(isPublishable(initialReview(), 'TEACHER')).toBe(false);
  });

  it('no sequence of edits, submits and reviews ever yields a stale approval', () => {
    // Deterministic pseudo-random walk (LCG), 2 000 steps over every transition.
    let seed = 42;
    const rand = (n: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed % n;
    };
    let c = initialReview();
    for (let i = 0; i < 2000; i++) {
      const seen = c.revision - rand(2); // sometimes act on an old revision
      const step = rand(4);
      const t =
        step === 0
          ? edit(c)
          : step === 1
            ? submit(c, seen, rand(2) ? delegated : teacherOwn)
            : review(c, seen, rand(2) ? 'APPROVE' : 'REQUEST_CHANGES', rand(2) ? 'note' : null);
      if (t.ok) c = t.next;
      if (c.state === 'APPROVED') expect(c.approvedRevision).toBe(c.revision);
      else expect(c.approvedRevision).toBeNull();
      if (c.state === 'SUBMITTED') expect(c.submittedRevision).toBe(c.revision);
      expect(isPublishable(c, 'TEACHER')).toBe(c.state === 'APPROVED');
    }
  });
});

// ── Who may submit and review (existing central policies) ──────────────────────────────────

const NOW = new Date('2026-12-12T10:00:00.000Z');
function actor(id: string, role: StoredRoleName, entitled = false): Actor {
  const ent = entitled
    ? {
        id: `ent-${id}`,
        userId: id,
        status: 'ACTIVE' as const,
        source: 'ADMIN_AUTHORIZATION' as const,
        canCreateCourse: true,
        canPublishCourse: true,
        validFrom: new Date(NOW.getTime() - 1000),
        expiresAt: null,
        grantedAt: NOW,
        grantedById: 'admin',
        grantReason: 'test',
        activatedAt: NOW,
        activatedById: 'admin',
        revokedAt: null,
        revokedById: null,
        revocationReason: null,
      }
    : null;
  return {
    id,
    role,
    isActive: true,
    entitlement: evaluateEntitlement(ent, { role, isActive: true }, NOW),
  };
}
const teacherCourse: CourseScope = {
  id: 'c',
  ownerId: 'teacher',
  ownerRole: 'TEACHER',
  status: 'DRAFT',
};
const indepCourse: CourseScope = {
  id: 'i',
  ownerId: 'indep',
  ownerRole: 'COURSE_CREATOR',
  status: 'DRAFT',
};
const M1 = { id: 'm1', courseVersionId: 'v1' };
const M2 = { id: 'm2', courseVersionId: 'v1' };
const grant = (over: Partial<DelegationScope> = {}): DelegationScope => ({
  id: 'p',
  courseId: 'c',
  creatorId: 'creator',
  scopeType: 'SELECTED_MODULES',
  courseVersionId: 'v1',
  moduleIds: ['m1'],
  canView: true,
  canEditVideos: true,
  canEditQuizzes: false,
  canSubmit: true,
  revokedAt: null,
  ...over,
});

describe('who may submit and review (policies.ts)', () => {
  const creator = actor('creator', 'COURSE_CREATOR');

  it('a delegate submits only inside the delegated modules and only with "can submit"', () => {
    expect(
      authorizeCourse(creator, 'content.submit', {
        course: teacherCourse,
        delegation: grant(),
        module: M1,
      }),
    ).toMatchObject({ allowed: true, relation: 'DELEGATED' });
    expect(
      authorizeCourse(creator, 'content.submit', {
        course: teacherCourse,
        delegation: grant(),
        module: M2,
      }),
    ).toMatchObject({ status: 404 });
    expect(
      authorizeCourse(creator, 'content.submit', {
        course: teacherCourse,
        delegation: grant({ canSubmit: false }),
        module: M1,
      }),
    ).toMatchObject({ status: 403, reason: 'DELEGATE_NOT_PERMITTED' });
  });

  it('only the owning Teacher reviews; delegates, Independent Creators and others cannot', () => {
    expect(
      authorizeCourse(actor('teacher', 'TEACHER', true), 'content.review', {
        course: teacherCourse,
      }),
    ).toMatchObject({ allowed: true, relation: 'OWNER' });
    // Reviewing never needs a course-creation entitlement…
    expect(
      authorizeCourse(actor('teacher', 'TEACHER'), 'content.review', { course: teacherCourse })
        .allowed,
    ).toBe(true);
    // …but is impossible on an archived course.
    expect(
      authorizeCourse(actor('teacher', 'TEACHER', true), 'content.review', {
        course: { ...teacherCourse, status: 'ARCHIVED' },
      }),
    ).toMatchObject({ status: 403, reason: 'COURSE_ARCHIVED' });
    expect(
      authorizeCourse(creator, 'content.review', {
        course: teacherCourse,
        delegation: grant(),
        module: M1,
      }),
    ).toMatchObject({ status: 403 });
    expect(
      authorizeCourse(actor('indep', 'COURSE_CREATOR', true), 'content.review', {
        course: indepCourse,
      }),
    ).toMatchObject({ status: 403, reason: 'ROLE_NOT_ALLOWED' });
    for (const who of [
      actor('admin', 'ADMIN'),
      actor('l', 'LEARNER'),
      actor('t2', 'TEACHER', true),
    ]) {
      expect(authorizeCourse(who, 'content.review', { course: teacherCourse })).toMatchObject({
        status: 404,
      });
    }
  });
});
