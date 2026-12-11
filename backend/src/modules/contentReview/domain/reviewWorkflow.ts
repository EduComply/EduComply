/**
 * Content submission and Teacher review workflow (SCRUM-57). Pure domain: no Express or Prisma.
 *
 *   DRAFT ──submit──▶ SUBMITTED ──approve──────────▶ APPROVED
 *     ▲                   └──request changes──▶ CHANGES_REQUESTED
 *     └────────── edit (from APPROVED or CHANGES_REQUESTED) ─────┘
 *
 * - An approval belongs to an exact content revision. Every edit increments the revision and
 *   returns the content to DRAFT, so editing approved content clears the approval.
 * - A review must name the revision it looked at; if the content changed meanwhile the review
 *   is refused (409 STALE_REVISION), so a stale approval can never be recorded.
 * - Requesting changes needs a comment; approving takes an optional one.
 * - Review is required only on Teacher-owned courses (delegated work). On a course owned by an
 *   Independent Course Creator, and for content the owning Teacher submits, there is no
 *   reviewer: submitting approves the current revision directly.
 * - SUBMITTED content is locked for editing until it is reviewed (409 CONTENT_UNDER_REVIEW).
 *   This is the proposed default; see docs/design/content-review.md (open decision 1).
 *
 * Who may submit or review is decided by the central policies ('content.submit',
 * 'content.review' in access/domain/policies.ts); this module only decides whether the
 * transition is valid for the content's current state.
 */

export const REVIEW_STATES = ['DRAFT', 'SUBMITTED', 'APPROVED', 'CHANGES_REQUESTED'] as const;
export type ReviewState = (typeof REVIEW_STATES)[number];

export const REVIEW_DECISIONS = ['APPROVE', 'REQUEST_CHANGES'] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

export const REVIEW_COMMENT_MAX = 2000;

/** The review fields a reviewable content row (e.g. a video lesson) carries. */
export interface ReviewableContent {
  state: ReviewState;
  /** Incremented by every content change. */
  revision: number;
  /** The revision sent for review (set while SUBMITTED, kept for history). */
  submittedRevision: number | null;
  /** The revision that was approved; null unless APPROVED. */
  approvedRevision: number | null;
}

export interface TransitionError {
  status: 409 | 422;
  code:
    | 'CONTENT_UNDER_REVIEW'
    | 'NOT_SUBMITTABLE'
    | 'NOT_SUBMITTED'
    | 'STALE_REVISION'
    | 'COMMENT_REQUIRED'
    | 'COMMENT_TOO_LONG';
  message: string;
}

export type Transition =
  | { ok: true; next: ReviewableContent; outcome: TransitionOutcome }
  | { ok: false; error: TransitionError };

/** What happened, for the audit event and the review history row. */
export type TransitionOutcome =
  'EDITED' | 'SUBMITTED' | 'APPROVED_WITHOUT_REVIEW' | 'APPROVED' | 'CHANGES_REQUESTED';

const fail = (status: 409 | 422, code: TransitionError['code'], message: string): Transition => ({
  ok: false,
  error: { status, code, message },
});

/** Content created now starts as revision 1 in DRAFT. */
export const initialReview = (): ReviewableContent => ({
  state: 'DRAFT',
  revision: 1,
  submittedRevision: null,
  approvedRevision: null,
});

/**
 * Who owns the course and in which capacity the actor submits. Review is needed only when a
 * delegated Course Creator submits work on a Teacher-owned course.
 */
export interface SubmitContext {
  relation: 'OWNER' | 'DELEGATED';
  /** The course owner's role now (TEACHER, or COURSE_CREATOR for an Independent Creator). */
  ownerRole: 'TEACHER' | 'COURSE_CREATOR';
}

export const reviewRequired = (ctx: SubmitContext): boolean =>
  ctx.relation === 'DELEGATED' && ctx.ownerRole === 'TEACHER';

/** A content change (any field). APPROVED and CHANGES_REQUESTED return to DRAFT. */
export function edit(content: ReviewableContent): Transition {
  if (content.state === 'SUBMITTED') {
    return fail(
      409,
      'CONTENT_UNDER_REVIEW',
      'This content is waiting for review and cannot be changed until the Teacher has reviewed it.',
    );
  }
  return {
    ok: true,
    outcome: 'EDITED',
    next: {
      state: 'DRAFT',
      revision: content.revision + 1,
      submittedRevision: content.submittedRevision,
      approvedRevision: null,
    },
  };
}

/**
 * Sends the current revision for review. `revision` is the revision the submitter saw; it must
 * still be current. Without a reviewer (see reviewRequired) the revision is approved at once.
 */
export function submit(
  content: ReviewableContent,
  revision: number,
  ctx: SubmitContext,
): Transition {
  if (content.state !== 'DRAFT') {
    return fail(
      409,
      'NOT_SUBMITTABLE',
      content.state === 'CHANGES_REQUESTED'
        ? 'Make the requested changes before submitting again.'
        : `Content in state ${content.state} cannot be submitted.`,
    );
  }
  if (revision !== content.revision) return stale(content);
  if (!reviewRequired(ctx)) {
    return {
      ok: true,
      outcome: 'APPROVED_WITHOUT_REVIEW',
      next: {
        state: 'APPROVED',
        revision: content.revision,
        submittedRevision: content.revision,
        approvedRevision: content.revision,
      },
    };
  }
  return {
    ok: true,
    outcome: 'SUBMITTED',
    next: {
      state: 'SUBMITTED',
      revision: content.revision,
      submittedRevision: content.revision,
      approvedRevision: null,
    },
  };
}

/** Normalises a review comment: trimmed; blank means none. */
export function normaliseComment(comment: string | null | undefined): string | null {
  const t = comment?.trim() ?? '';
  return t === '' ? null : t;
}

/**
 * The Teacher's decision on submitted content. `revision` is the revision the Teacher reviewed:
 * it must be the submitted, still-current revision, so an approval always matches exactly the
 * content that was looked at.
 */
export function review(
  content: ReviewableContent,
  revision: number,
  decision: ReviewDecision,
  comment: string | null,
): Transition {
  if (content.state !== 'SUBMITTED') {
    return fail(409, 'NOT_SUBMITTED', 'Only submitted content can be reviewed.');
  }
  if (revision !== content.revision || content.submittedRevision !== content.revision) {
    return stale(content);
  }
  const text = normaliseComment(comment);
  if (text !== null && text.length > REVIEW_COMMENT_MAX) {
    return fail(422, 'COMMENT_TOO_LONG', `A comment has at most ${REVIEW_COMMENT_MAX} characters.`);
  }
  if (decision === 'REQUEST_CHANGES') {
    if (text === null) {
      return fail(422, 'COMMENT_REQUIRED', 'Explain what should change when requesting changes.');
    }
    return {
      ok: true,
      outcome: 'CHANGES_REQUESTED',
      next: { ...content, state: 'CHANGES_REQUESTED', approvedRevision: null },
    };
  }
  return {
    ok: true,
    outcome: 'APPROVED',
    next: { ...content, state: 'APPROVED', approvedRevision: content.revision },
  };
}

/**
 * Publish eligibility for SCRUM-58: on a Teacher-owned course every piece of content must be
 * APPROVED at its current revision. Courses of Independent Course Creators need no review.
 */
export function isPublishable(
  content: ReviewableContent,
  ownerRole: SubmitContext['ownerRole'],
): boolean {
  if (ownerRole === 'COURSE_CREATOR') return true;
  return content.state === 'APPROVED' && content.approvedRevision === content.revision;
}

function stale(content: ReviewableContent): Transition {
  return fail(
    409,
    'STALE_REVISION',
    `The content changed meanwhile (now revision ${content.revision}). Reload it and try again.`,
  );
}
