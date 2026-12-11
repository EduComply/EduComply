/**
 * Content submission and Teacher review of video lessons (SCRUM-57).
 *
 * Who (policies.ts): submitting uses 'content.submit' on the video's module — a delegated
 * Course Creator with "can submit" inside the delegated modules, or the owner with an
 * entitlement. Reviewing uses 'content.review' — only the owning Teacher. Everyone else gets
 * 404 (not in scope) or 403 (in scope, not allowed).
 *
 * What (domain/reviewWorkflow.ts): DRAFT → SUBMITTED → APPROVED | CHANGES_REQUESTED, approvals
 * bound to the exact revision, owners skip review. PostgreSQL bumps the revision on every
 * content edit, refuses edits while SUBMITTED and accepts only valid transitions.
 *
 * Concurrency: submit and review run in one transaction that locks the course, the actor's and
 * owner's user rows and the actor's grant (FOR SHARE — the F-01 pattern), then the version, the
 * video and its review row (FOR UPDATE, the same course → version → video order as the video
 * editing use cases). A concurrent edit either commits first (the review then fails with
 * STALE_REVISION) or waits (and then returns the video to DRAFT), so a stale approval can
 * never be stored. The change, its history row and its audit event commit together.
 */
import {
  AccessAudit,
  courseResource,
  loadActor,
  summary,
  type UserSummary,
} from '../../access/application/accessService.js';
import { AccessError, enforce, notFound } from '../../access/application/errors.js';
import type { Clock, CourseRecord, VersionRecord } from '../../access/application/ports.js';
import {
  authorizeCourse,
  authorizeSystem,
  type CourseResource,
} from '../../access/domain/policies.js';
import { AuditAction } from '../../audit/domain/auditActions.js';
import type { AuthUser, RequestContext } from '../../auth/application/ports.js';
import {
  isPublishable,
  normaliseComment,
  review as reviewTransition,
  submit as submitTransition,
  type ReviewDecision,
  type ReviewState,
  type ReviewableContent,
  type SubmitContext,
  type Transition,
} from '../domain/reviewWorkflow.js';
import type {
  ContentReviewReader,
  ContentReviewStore,
  ContentReviewTx,
  ReviewEventRecord,
  ReviewItemRecord,
  VideoReviewRecord,
} from './ports.js';

export interface ReviewDecisionView {
  action: ReviewEventRecord['action'];
  revision: number;
  comment: string | null;
  by: UserSummary | null;
  at: Date;
}

export interface VideoReviewView {
  videoId: string;
  courseId: string;
  courseVersionId: string;
  title: string;
  moduleId: string;
  state: ReviewState;
  revision: number;
  submittedRevision: number | null;
  approvedRevision: number | null;
  submittedBy: UserSummary | null;
  submittedAt: Date | null;
  /** The newest submission or decision, with the Teacher's comment. */
  lastDecision: ReviewDecisionView | null;
}

export interface VideoReviewDetail {
  review: VideoReviewView;
  /** Every submission and decision, oldest first. */
  history: ReviewDecisionView[];
}

export interface PublishReviewBlocker {
  path: string;
  code: 'CONTENT_NOT_APPROVED';
  message: string;
}

const ctxAudit = (ctx: RequestContext) => ({ requestId: ctx.requestId, ip: ctx.ip });
const toContent = (r: VideoReviewRecord): ReviewableContent => ({
  state: r.state,
  revision: r.revision,
  submittedRevision: r.submittedRevision,
  approvedRevision: r.approvedRevision,
});
const ownerRoleOf = (role: string | null | undefined): SubmitContext['ownerRole'] =>
  role === 'COURSE_CREATOR' ? 'COURSE_CREATOR' : 'TEACHER';

function unwrap(t: Transition) {
  if (!t.ok) throw new AccessError(t.error.status, t.error.code, t.error.message);
  return t;
}

/**
 * Publish check for SCRUM-58 (call it from publishService's `reviewBlockers`): on a
 * Teacher-owned course every video of the version must be APPROVED at its current revision.
 * Independent Course Creators' courses need no review.
 */
export function reviewBlockersOf(
  videos: ReadonlyArray<{ id: string; title: string }>,
  reviews: readonly VideoReviewRecord[],
  ownerRole: SubmitContext['ownerRole'],
): PublishReviewBlocker[] {
  if (ownerRole === 'COURSE_CREATOR') return [];
  const byVideo = new Map(reviews.map((r) => [r.videoId, r]));
  return videos
    .filter((v) => {
      const r = byVideo.get(v.id);
      return !r || !isPublishable(toContent(r), ownerRole);
    })
    .map((v) => ({
      path: `video:${v.id}`,
      code: 'CONTENT_NOT_APPROVED' as const,
      message: `"${v.title}" is ${byVideo.get(v.id)?.state ?? 'DRAFT'}; the Teacher must approve it.`,
    }));
}

export class ContentReviewService {
  private readonly store: ContentReviewStore;
  private readonly clock: Clock;

  constructor(store: ContentReviewStore, clock: Clock) {
    this.store = store;
    this.clock = clock;
  }

  /** Submits the video's current revision for review (owners: approved at once). */
  async submit(
    user: AuthUser,
    videoId: string,
    revision: number,
    ctx: RequestContext,
  ): Promise<VideoReviewView> {
    const saved = await this.store.transaction(async (tx) => {
      const w = await this.writeContext(tx, user, videoId, 'content.submit', ctx);
      const t = unwrap(
        submitTransition(toContent(w.review), revision, {
          relation: w.relation,
          ownerRole: w.ownerRole,
        }),
      );
      const next = await tx.saveVideoReview(videoId, {
        state: t.next.state,
        submittedRevision: t.next.submittedRevision,
        approvedRevision: t.next.approvedRevision,
        submittedById: user.id,
        submittedAt: this.clock.now(),
      });
      const action = t.outcome === 'SUBMITTED' ? 'SUBMITTED' : 'APPROVED_WITHOUT_REVIEW';
      await tx.insertReviewEvent({
        videoId,
        courseId: w.course.id,
        courseVersionId: w.version.id,
        revision: t.next.revision,
        action,
        actorId: user.id,
        comment: null,
      });
      await tx.audit({
        action:
          action === 'SUBMITTED'
            ? AuditAction.ContentSubmitted
            : AuditAction.ContentApprovedWithoutReview,
        actorId: user.id,
        targetType: 'video',
        targetId: videoId,
        metadata: {
          courseId: w.course.id,
          versionId: w.version.id,
          revision: t.next.revision,
          relation: w.relation,
        },
        ...ctxAudit(ctx),
      });
      return { next, course: w.course };
    });
    return this.view(this.store.read, saved.course.id, saved.next);
  }

  /** The owning Teacher approves or requests changes on the exact revision reviewed. */
  async review(
    user: AuthUser,
    videoId: string,
    input: { revision: number; decision: ReviewDecision; comment?: string | null | undefined },
    ctx: RequestContext,
  ): Promise<VideoReviewView> {
    const saved = await this.store.transaction(async (tx) => {
      const w = await this.writeContext(tx, user, videoId, 'content.review', ctx);
      const comment = normaliseComment(input.comment);
      const t = unwrap(
        reviewTransition(toContent(w.review), input.revision, input.decision, comment),
      );
      const next = await tx.saveVideoReview(videoId, {
        state: t.next.state,
        submittedRevision: t.next.submittedRevision,
        approvedRevision: t.next.approvedRevision,
      });
      const action = t.outcome === 'APPROVED' ? 'APPROVED' : 'CHANGES_REQUESTED';
      await tx.insertReviewEvent({
        videoId,
        courseId: w.course.id,
        courseVersionId: w.version.id,
        revision: t.next.revision,
        action,
        actorId: user.id,
        comment,
      });
      await tx.audit({
        action:
          action === 'APPROVED' ? AuditAction.ContentApproved : AuditAction.ContentChangesRequested,
        actorId: user.id,
        targetType: 'video',
        targetId: videoId,
        metadata: {
          courseId: w.course.id,
          versionId: w.version.id,
          revision: t.next.revision,
          submittedById: w.review.submittedById,
          hasComment: comment !== null,
        },
        ...ctxAudit(ctx),
      });
      return { next, course: w.course };
    });
    return this.view(this.store.read, saved.course.id, saved.next);
  }

  /** Review status and history of one video ('module.view': owner, or delegate in scope). */
  async videoReviews(user: AuthUser, videoId: string): Promise<VideoReviewDetail> {
    const db = this.store.read;
    const video = await db.getVideo(videoId);
    if (!video) throw notFound();
    const version = await db.getVersionById(video.courseVersionId);
    const course = version ? await db.getCourse(version.courseId) : null;
    if (!course) throw notFound();
    const actor = await loadActor(db, user, this.clock);
    const resource = await courseResource(db, course, user.id);
    enforce(
      authorizeCourse(actor, 'module.view', {
        ...resource,
        module: { id: video.moduleId, courseVersionId: video.courseVersionId },
      }),
    );
    const review = await db.getVideoReview(videoId);
    if (!review) throw notFound();
    const events = await db.listReviewEvents(videoId);
    const people = await this.people(
      db,
      events.map((e) => e.actorId),
    );
    return {
      review: await this.view(db, course.id, review),
      history: events.map((e) => this.decision(e, people)),
    };
  }

  /** The Teacher's queue for one course ('content.review'); SUBMITTED unless asked otherwise. */
  async courseQueue(
    user: AuthUser,
    courseId: string,
    query: { states: readonly ReviewState[]; limit: number; cursor?: string | undefined },
  ) {
    const db = this.store.read;
    const course = await db.getCourse(courseId);
    if (!course) throw notFound();
    const actor = await loadActor(db, user, this.clock);
    enforce(authorizeCourse(actor, 'content.review', await courseResource(db, course, user.id)));
    const versions = await db.listVersions(course.id);
    const rows = await db.listReviewItems(
      versions.map((v) => v.id),
      { ...query, limit: query.limit + 1 },
    );
    return this.page(db, rows, query.limit, new Map(versions.map((v) => [v.id, course.id])));
  }

  /** A Course Creator's own submissions on courses they still have access to. */
  async mySubmissions(
    user: AuthUser,
    query: { states: readonly ReviewState[]; limit: number; cursor?: string | undefined },
  ) {
    const db = this.store.read;
    enforce(authorizeSystem(await loadActor(db, user, this.clock), 'submission.list_own'));
    const grants = await db.listActivePermissionsForCreator(user.id);
    const versions = await db.listVersionsForCourses([...new Set(grants.map((g) => g.courseId))]);
    const rows = await db.listSubmissions(
      user.id,
      versions.map((v) => v.id),
      { ...query, limit: query.limit + 1 },
    );
    return this.page(db, rows, query.limit, new Map(versions.map((v) => [v.id, v.courseId])));
  }

  // ── helpers ──────────────────────────────────────────────────────────────────────────────

  private async writeContext(
    tx: ContentReviewTx,
    user: AuthUser,
    videoId: string,
    action: 'content.submit' | 'content.review',
    ctx: RequestContext,
  ): Promise<{
    course: CourseRecord;
    version: VersionRecord;
    review: VideoReviewRecord;
    relation: 'OWNER' | 'DELEGATED';
    ownerRole: SubmitContext['ownerRole'];
  }> {
    const found = await tx.getVideo(videoId);
    if (!found) throw notFound();
    const located = await tx.getVersionById(found.courseVersionId);
    if (!located) throw notFound();
    const course = await tx.lockCourse(located.courseId);
    if (!course) throw notFound();
    const locked = new Map(
      (await tx.lockUsersForShare([user.id, course.ownerId])).map((u) => [u.id, u]),
    );
    const me = locked.get(user.id);
    const current: AuthUser = me
      ? { ...user, role: me.role, isActive: me.isActive }
      : { ...user, isActive: false };
    const actor = await loadActor(tx, current, this.clock);
    const ownerRole = locked.get(course.ownerId)?.role ?? null;
    const resource: CourseResource = {
      course: { id: course.id, ownerId: course.ownerId, ownerRole, status: course.status },
      delegation: await tx.lockActivePermissionForShare(course.id, user.id),
      module: { id: found.moduleId, courseVersionId: found.courseVersionId },
    };
    const decision = authorizeCourse(actor, action, resource);
    if (!decision.allowed) {
      await this.store.auditBestEffort({
        action: AccessAudit.AccessDenied,
        actorId: user.id,
        targetType: 'video',
        targetId: videoId,
        metadata: { attempted: action, status: decision.status, role: current.role },
        ...ctxAudit(ctx),
      });
    }
    enforce(decision);
    const version = await tx.lockVersion(course.id, located.id);
    if (!version) throw notFound();
    if (version.status !== 'DRAFT') {
      throw new AccessError(
        409,
        'VERSION_NOT_EDITABLE',
        'Published versions are immutable: review happens in a draft version.',
      );
    }
    if (!(await tx.lockVideo(videoId))) throw notFound();
    const review = await tx.lockVideoReview(videoId);
    if (!review) throw notFound();
    return {
      course,
      version,
      review,
      relation: decision.relation ?? 'OWNER',
      ownerRole: ownerRoleOf(ownerRole),
    };
  }

  private async people(db: ContentReviewReader, ids: readonly string[]) {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    return new Map((await db.getUsers(unique)).map((u) => [u.id, u]));
  }

  private decision(
    e: ReviewEventRecord,
    people: Map<string, Parameters<typeof summary>[0]>,
  ): ReviewDecisionView {
    return {
      action: e.action,
      revision: e.revision,
      comment: e.comment,
      by: summary(people.get(e.actorId)),
      at: e.createdAt,
    };
  }

  private async view(
    db: ContentReviewReader,
    courseId: string,
    r: VideoReviewRecord,
  ): Promise<VideoReviewView> {
    const video = await db.getVideo(r.videoId);
    return (
      await this.views(
        db,
        [
          {
            ...r,
            video: {
              id: r.videoId,
              title: video?.title ?? '',
              moduleId: video?.moduleId ?? '',
              sequenceOrder: video?.sequenceOrder ?? 0,
            },
          },
        ],
        new Map([[r.courseVersionId, courseId]]),
      )
    )[0]!;
  }

  private async views(
    db: ContentReviewReader,
    rows: ReviewItemRecord[],
    courseOf: Map<string, string>,
  ): Promise<VideoReviewView[]> {
    const latest = await db.latestReviewEvents(rows.map((r) => r.videoId));
    const people = await this.people(db, [
      ...rows.map((r) => r.submittedById ?? ''),
      ...[...latest.values()].map((e) => e.actorId),
    ]);
    return rows.map((r) => {
      const last = latest.get(r.videoId);
      return {
        videoId: r.videoId,
        courseId: courseOf.get(r.courseVersionId) ?? '',
        courseVersionId: r.courseVersionId,
        title: r.video.title,
        moduleId: r.video.moduleId,
        state: r.state,
        revision: r.revision,
        submittedRevision: r.submittedRevision,
        approvedRevision: r.approvedRevision,
        submittedBy: summary(people.get(r.submittedById ?? '')),
        submittedAt: r.submittedAt,
        lastDecision: last ? this.decision(last, people) : null,
      };
    });
  }

  private async page(
    db: ContentReviewReader,
    rows: ReviewItemRecord[],
    limit: number,
    courseOf: Map<string, string>,
  ) {
    const page = rows.slice(0, limit);
    return {
      data: await this.views(db, page, courseOf),
      page: { nextCursor: rows.length > limit ? (page.at(-1)?.videoId ?? null) : null, limit },
    };
  }
}
