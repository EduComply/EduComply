/**
 * SCRUM-61 — sensitive video segments: a part [start, end) of a lesson with a warning text that
 * learners see before it plays (playback is Sprint 3, SCRUM-63). Learners only ever get APPROVED
 * segments (`approvedForPlayback`).
 *
 * Workflow: DRAFT → SUBMITTED → APPROVED, or REJECTED (with a comment) → edited → DRAFT.
 * Editing a segment in any state makes it DRAFT again: an approval belongs to the exact text
 * and times that were approved.
 *
 * Who may do what (policies.ts, unchanged):
 *  - view: `module.view` (owner, or a delegate whose scope includes the lesson's module);
 *  - create, edit, delete: `content.edit_videos` on the lesson's module;
 *  - submit: `content.submit` on the module (delegates need "can submit");
 *  - approve / reject: `content.review` — only the owning Teacher. An Independent Course Creator
 *    (owner of their own course) needs no review: their submit approves the segment directly.
 * Segments change only while the lesson's version is DRAFT (409 VERSION_NOT_EDITABLE here,
 * `segment_guard` in the database). Every change is audited in the same transaction.
 */
import type { AuthUser, RequestContext } from '../../auth/application/ports.js';
import { AccessAudit, courseResource, loadActor } from '../../access/application/accessService.js';
import { AccessError, enforce, notFound } from '../../access/application/errors.js';
import type {
  AccessStore,
  AccessTx,
  Clock,
  CourseRecord,
  SegmentChange,
  SegmentRecord,
  VersionRecord,
  VideoRecord,
} from '../../access/application/ports.js';
import { authorizeCourse, type CourseAction } from '../../access/domain/policies.js';

export interface SegmentInput {
  startSeconds: number;
  endSeconds: number;
  warningText: string;
}

export type SegmentPatch = Partial<SegmentInput>;

export interface ReviewInput {
  decision: 'APPROVE' | 'REJECT';
  comment?: string | undefined;
}

const notEditable = () =>
  new AccessError(
    409,
    'VERSION_NOT_EDITABLE',
    'Published versions are immutable. Create a new draft version to change content.',
  );

const wrongState = (status: string, wanted: string) =>
  new AccessError(
    409,
    'INVALID_SEGMENT_STATE',
    `This segment is ${status}; this step needs a ${wanted} segment.`,
  );

interface Loaded {
  course: CourseRecord;
  version: VersionRecord;
  video: VideoRecord;
}

export class SegmentService {
  private readonly store: AccessStore;
  private readonly clock: Clock;

  constructor(store: AccessStore, clock: Clock) {
    this.store = store;
    this.clock = clock;
  }

  /** All segments of a lesson, any status (authoring view). Out of scope → 404. */
  async list(user: AuthUser, videoId: string): Promise<SegmentRecord[]> {
    const db = this.store.read;
    const video = await db.getVideo(videoId);
    if (!video) throw notFound();
    const version = await db.getVersionById(video.courseVersionId);
    const course = version ? await db.getCourse(version.courseId) : null;
    if (!course) throw notFound();
    const [module] = await db.getModules([video.moduleId]);
    if (!module) throw notFound();
    const actor = await loadActor(db, user, this.clock);
    const resource = await courseResource(db, course, user.id);
    enforce(authorizeCourse(actor, 'module.view', { ...resource, module }));
    return db.listSegments([video.id]);
  }

  /**
   * What a learner's player may show: APPROVED segments only. Not routed yet — the playback
   * use case (Sprint 3, SCRUM-63) authorizes the learner and then calls this.
   */
  async approvedForPlayback(videoId: string): Promise<SegmentRecord[]> {
    const all = await this.store.read.listSegments([videoId]);
    return all.filter((g) => g.status === 'APPROVED');
  }

  async create(
    user: AuthUser,
    videoId: string,
    input: SegmentInput,
    ctx: RequestContext,
  ): Promise<SegmentRecord> {
    return this.store.transaction(async (tx) => {
      const { course, version, video } = await this.lockVideoFor(
        tx,
        user,
        videoId,
        'content.edit_videos',
        ctx,
      );
      await this.checkRange(tx, video, input.startSeconds, input.endSeconds, null);
      const segment = await tx.insertSegment({
        videoId: video.id,
        startSeconds: input.startSeconds,
        endSeconds: input.endSeconds,
        warningText: input.warningText,
        status: 'DRAFT',
        approvedById: null,
        approvedAt: null,
        createdById: user.id,
      });
      await this.audit(tx, AccessAudit.SegmentCreated, user, segment, course, version, ctx, {
        startSeconds: segment.startSeconds,
        endSeconds: segment.endSeconds,
      });
      return segment;
    });
  }

  /** Any change makes the segment DRAFT again and clears an approval or a rejection. */
  async update(
    user: AuthUser,
    segmentId: string,
    input: SegmentPatch,
    ctx: RequestContext,
  ): Promise<SegmentRecord> {
    return this.store.transaction(async (tx) => {
      const { course, version, video, segment } = await this.lockSegmentFor(
        tx,
        user,
        segmentId,
        'content.edit_videos',
        ctx,
      );
      const change: SegmentChange = {};
      if (input.startSeconds !== undefined && input.startSeconds !== segment.startSeconds) {
        change.startSeconds = input.startSeconds;
      }
      if (input.endSeconds !== undefined && input.endSeconds !== segment.endSeconds) {
        change.endSeconds = input.endSeconds;
      }
      if (input.warningText !== undefined && input.warningText !== segment.warningText) {
        change.warningText = input.warningText;
      }
      const fields = Object.keys(change);
      if (fields.length === 0) return segment;
      await this.checkRange(
        tx,
        video,
        change.startSeconds ?? segment.startSeconds,
        change.endSeconds ?? segment.endSeconds,
        segment.id,
      );
      Object.assign(change, {
        status: 'DRAFT',
        approvedById: null,
        approvedAt: null,
        reviewComment: null,
      } satisfies SegmentChange);
      const updated = await tx.updateSegment(segment.id, change);
      await this.audit(tx, AccessAudit.SegmentUpdated, user, updated, course, version, ctx, {
        fields,
        previousStatus: segment.status,
      });
      return updated;
    });
  }

  async remove(user: AuthUser, segmentId: string, ctx: RequestContext): Promise<void> {
    await this.store.transaction(async (tx) => {
      const { course, version, segment } = await this.lockSegmentFor(
        tx,
        user,
        segmentId,
        'content.edit_videos',
        ctx,
      );
      await tx.deleteSegment(segment.id);
      await this.audit(tx, AccessAudit.SegmentDeleted, user, segment, course, version, ctx, {
        status: segment.status,
        startSeconds: segment.startSeconds,
        endSeconds: segment.endSeconds,
      });
    });
  }

  /**
   * DRAFT or REJECTED → SUBMITTED for the Teacher's review. An Independent Course Creator who
   * owns the course has no reviewer: the segment is APPROVED by them directly.
   */
  async submit(user: AuthUser, segmentId: string, ctx: RequestContext): Promise<SegmentRecord> {
    return this.store.transaction(async (tx) => {
      const { course, version, segment } = await this.lockSegmentFor(
        tx,
        user,
        segmentId,
        'content.submit',
        ctx,
      );
      if (segment.status !== 'DRAFT' && segment.status !== 'REJECTED') {
        throw wrongState(segment.status, 'DRAFT or REJECTED');
      }
      const independentOwner = course.ownerId === user.id && user.role === 'COURSE_CREATOR';
      if (independentOwner) {
        const approved = await tx.updateSegment(segment.id, {
          status: 'APPROVED',
          approvedById: user.id,
          approvedAt: this.clock.now(),
          reviewComment: null,
        });
        await this.audit(tx, AccessAudit.SegmentApproved, user, approved, course, version, ctx, {
          independentCreator: true,
        });
        return approved;
      }
      const submitted = await tx.updateSegment(segment.id, {
        status: 'SUBMITTED',
        reviewComment: null,
      });
      await this.audit(tx, AccessAudit.SegmentSubmitted, user, submitted, course, version, ctx, {
        previousStatus: segment.status,
      });
      return submitted;
    });
  }

  /**
   * The owning Teacher approves or rejects. Approve: a SUBMITTED segment, or the Teacher's own
   * DRAFT. Reject: a SUBMITTED segment, with a comment for the author.
   */
  async review(
    user: AuthUser,
    segmentId: string,
    input: ReviewInput,
    ctx: RequestContext,
  ): Promise<SegmentRecord> {
    return this.store.transaction(async (tx) => {
      const { course, version, segment } = await this.lockSegmentFor(
        tx,
        user,
        segmentId,
        'content.review',
        ctx,
      );
      if (input.decision === 'APPROVE') {
        if (segment.status !== 'SUBMITTED' && segment.status !== 'DRAFT') {
          throw wrongState(segment.status, 'SUBMITTED or DRAFT');
        }
        const approved = await tx.updateSegment(segment.id, {
          status: 'APPROVED',
          approvedById: user.id,
          approvedAt: this.clock.now(),
          reviewComment: input.comment ?? null,
        });
        await this.audit(tx, AccessAudit.SegmentApproved, user, approved, course, version, ctx, {
          previousStatus: segment.status,
        });
        return approved;
      }
      if (segment.status !== 'SUBMITTED') throw wrongState(segment.status, 'SUBMITTED');
      if (!input.comment) {
        throw new AccessError(422, 'COMMENT_REQUIRED', 'Say what should change when rejecting.');
      }
      const rejected = await tx.updateSegment(segment.id, {
        status: 'REJECTED',
        reviewComment: input.comment,
      });
      await this.audit(tx, AccessAudit.SegmentRejected, user, rejected, course, version, ctx, {
        comment: input.comment,
      });
      return rejected;
    });
  }

  // ── helpers ──────────────────────────────────────────────────────────────────────────────

  /** 0 <= start < end <= duration, and no overlap with the lesson's other segments. */
  private async checkRange(
    tx: AccessTx,
    video: VideoRecord,
    start: number,
    end: number,
    selfId: string | null,
  ): Promise<void> {
    if (start < 0 || end <= start) {
      throw new AccessError(422, 'INVALID_SEGMENT_RANGE', 'The segment must start before it ends.');
    }
    if (video.durationSeconds === null) {
      throw new AccessError(
        422,
        'VIDEO_DURATION_REQUIRED',
        "Set the lesson's duration before marking sensitive segments.",
      );
    }
    if (end > video.durationSeconds) {
      throw new AccessError(
        422,
        'SEGMENT_OUTSIDE_VIDEO',
        `The segment must end within the lesson (${video.durationSeconds} seconds).`,
      );
    }
    const others = await tx.listSegments([video.id]);
    const clash = others.find(
      (g) => g.id !== selfId && g.startSeconds < end && start < g.endSeconds,
    );
    if (clash) {
      throw new AccessError(
        409,
        'SEGMENT_OVERLAP',
        `The segment overlaps another one (${clash.startSeconds}–${clash.endSeconds} s).`,
      );
    }
  }

  /**
   * Authorizes `action` on the lesson's module (a denial is audited, best effort), then locks
   * course → version → video (the lock order used everywhere) and requires a DRAFT version.
   */
  private async lockVideoFor(
    tx: AccessTx,
    user: AuthUser,
    videoId: string,
    action: CourseAction,
    ctx: RequestContext,
  ): Promise<Loaded> {
    const found = await tx.getVideo(videoId);
    if (!found) throw notFound();
    const unlocked = await tx.getVersionById(found.courseVersionId);
    if (!unlocked) throw notFound();
    const course = await tx.lockCourse(unlocked.courseId);
    if (!course) throw notFound();
    const [module] = await tx.getModules([found.moduleId]);
    if (!module) throw notFound();
    const actor = await loadActor(tx, user, this.clock);
    const resource = await courseResource(tx, course, user.id);
    const decision = authorizeCourse(actor, action, { ...resource, module });
    if (!decision.allowed) {
      await this.store.auditBestEffort({
        action: AccessAudit.AccessDenied,
        actorId: user.id,
        targetType: 'video',
        targetId: videoId,
        metadata: { attempted: action, status: decision.status, role: user.role },
        requestId: ctx.requestId,
        ip: ctx.ip,
      });
    }
    enforce(decision);
    const version = await tx.lockVersion(course.id, unlocked.id);
    if (!version) throw notFound();
    if (version.status !== 'DRAFT') throw notEditable();
    const video = await tx.lockVideo(videoId);
    if (!video) throw notFound();
    return { course, version, video };
  }

  private async lockSegmentFor(
    tx: AccessTx,
    user: AuthUser,
    segmentId: string,
    action: CourseAction,
    ctx: RequestContext,
  ): Promise<Loaded & { segment: SegmentRecord }> {
    const found = await tx.getSegment(segmentId);
    if (!found) throw notFound();
    const loaded = await this.lockVideoFor(tx, user, found.videoId, action, ctx);
    const segment = await tx.lockSegment(segmentId);
    if (!segment) throw notFound();
    return { ...loaded, segment };
  }

  private audit(
    tx: AccessTx,
    action: (typeof AccessAudit)[keyof typeof AccessAudit],
    user: AuthUser,
    segment: SegmentRecord,
    course: CourseRecord,
    version: VersionRecord,
    ctx: RequestContext,
    extra: Record<string, unknown>,
  ): Promise<void> {
    return tx.audit({
      action,
      actorId: user.id,
      targetType: 'video_segment',
      targetId: segment.id,
      metadata: {
        courseId: course.id,
        versionId: version.id,
        videoId: segment.videoId,
        status: segment.status,
        ...extra,
      },
      requestId: ctx.requestId,
      ip: ctx.ip,
    });
  }
}
