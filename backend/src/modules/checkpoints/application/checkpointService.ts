/**
 * SCRUM-60 — checkpoint questions at video timestamps.
 *
 * A checkpoint puts a question from the course's question banks (SCRUM-18) at a moment of a
 * video lesson, e.g. 02:30. The video pauses there; after a wrong answer it replays from the
 * "replay from" time, e.g. 02:10, before another try (learner playback: SCRUM-27 / SCRUM-66).
 *
 * Rules: 0 <= replay-from < timestamp <= the lesson's duration (422 INVALID_CHECKPOINT_TIME,
 * CHECKPOINT_OUTSIDE_VIDEO, VIDEO_DURATION_REQUIRED); one checkpoint per moment of a lesson
 * (409 CHECKPOINT_TIME_TAKEN); only active questions of the same course from an active bank
 * (422 QUESTION_NOT_AVAILABLE); only while the version is DRAFT (409 VERSION_NOT_EDITABLE).
 * The database's checkpoint_guard enforces the same.
 *
 * Who may do what (policies.ts, unchanged):
 *  - view: `module.view` on the lesson's module;
 *  - add, move, change, delete: `content.edit_quizzes` on the lesson's module (owner with an
 *    entitlement, or a delegate with "edit quizzes" in scope).
 * Every change is audited in the same transaction; denied attempts best effort.
 */
import type { AuthUser, RequestContext } from '../../auth/application/ports.js';
import { courseResource, loadActor } from '../../access/application/accessService.js';
import { AccessError, enforce, notFound } from '../../access/application/errors.js';
import type {
  Clock,
  CourseRecord,
  VersionRecord,
  VideoRecord,
} from '../../access/application/ports.js';
import { authorizeCourse } from '../../access/domain/policies.js';
import { AuditAction, type AuditActionName } from '../../audit/domain/auditActions.js';
import type { QuestionContent } from '../../questionBanks/domain/question.js';
import type {
  CheckpointChange,
  CheckpointReader,
  CheckpointRecord,
  CheckpointStore,
  CheckpointTx,
} from './ports.js';

export interface CheckpointInput {
  timestampSeconds: number;
  replayFromSeconds: number;
  questionId: string;
}

/** Staff view: the checkpoint with its question's current revision and answer key. */
export interface CheckpointView extends CheckpointRecord {
  question: { revision: number; retired: boolean; content: QuestionContent } | null;
}

const notEditable = () =>
  new AccessError(
    409,
    'VERSION_NOT_EDITABLE',
    'Published versions are immutable. Create a new draft version to change checkpoints.',
  );

export class CheckpointService {
  private readonly store: CheckpointStore;
  private readonly clock: Clock;

  constructor(store: CheckpointStore, clock: Clock) {
    this.store = store;
    this.clock = clock;
  }

  /** The lesson's checkpoints by time. Out of scope → 404. */
  async list(user: AuthUser, videoId: string): Promise<CheckpointView[]> {
    const db = this.store.read;
    const { course, video } = await this.authorizeRead(db, user, videoId);
    return this.views(db, course, await db.listCheckpoints([video.id]));
  }

  async create(
    user: AuthUser,
    videoId: string,
    input: CheckpointInput,
    ctx: RequestContext,
  ): Promise<CheckpointView> {
    return this.store.transaction(async (tx) => {
      const { course, version, video } = await this.lockForEdit(tx, user, videoId, ctx);
      await this.checkTimes(tx, video, input.timestampSeconds, input.replayFromSeconds, null);
      await this.checkQuestion(tx, course, input.questionId);
      const created = await tx.insertCheckpoint({
        videoId: video.id,
        timestampSeconds: input.timestampSeconds,
        replayFromSeconds: input.replayFromSeconds,
        questionId: input.questionId,
        createdById: user.id,
      });
      await this.audit(tx, AuditAction.CheckpointCreated, user, created, course, version, ctx, {
        timestampSeconds: created.timestampSeconds,
        replayFromSeconds: created.replayFromSeconds,
        questionId: created.questionId,
      });
      return (await this.views(tx, course, [created]))[0]!;
    });
  }

  async update(
    user: AuthUser,
    videoId: string,
    checkpointId: string,
    input: Partial<CheckpointInput>,
    ctx: RequestContext,
  ): Promise<CheckpointView> {
    return this.store.transaction(async (tx) => {
      const { course, version, video } = await this.lockForEdit(tx, user, videoId, ctx);
      const current = await tx.lockCheckpoint(checkpointId);
      if (!current || current.videoId !== video.id) throw notFound();
      const change: CheckpointChange = {};
      if (
        input.timestampSeconds !== undefined &&
        input.timestampSeconds !== current.timestampSeconds
      ) {
        change.timestampSeconds = input.timestampSeconds;
      }
      if (
        input.replayFromSeconds !== undefined &&
        input.replayFromSeconds !== current.replayFromSeconds
      ) {
        change.replayFromSeconds = input.replayFromSeconds;
      }
      if (input.questionId !== undefined && input.questionId !== current.questionId) {
        change.questionId = input.questionId;
      }
      const fields = Object.keys(change);
      if (fields.length === 0) return (await this.views(tx, course, [current]))[0]!;
      await this.checkTimes(
        tx,
        video,
        change.timestampSeconds ?? current.timestampSeconds,
        change.replayFromSeconds ?? current.replayFromSeconds,
        current.id,
      );
      if (change.questionId) await this.checkQuestion(tx, course, change.questionId);
      const updated = await tx.updateCheckpoint(current.id, change);
      await this.audit(tx, AuditAction.CheckpointUpdated, user, updated, course, version, ctx, {
        fields,
      });
      return (await this.views(tx, course, [updated]))[0]!;
    });
  }

  async remove(
    user: AuthUser,
    videoId: string,
    checkpointId: string,
    ctx: RequestContext,
  ): Promise<void> {
    await this.store.transaction(async (tx) => {
      const { course, version, video } = await this.lockForEdit(tx, user, videoId, ctx);
      const current = await tx.lockCheckpoint(checkpointId);
      if (!current || current.videoId !== video.id) throw notFound();
      await tx.deleteCheckpoint(current.id);
      await this.audit(tx, AuditAction.CheckpointDeleted, user, current, course, version, ctx, {
        timestampSeconds: current.timestampSeconds,
        questionId: current.questionId,
      });
    });
  }

  // ── helpers ──────────────────────────────────────────────────────────────────────────────

  /** replay-from < timestamp <= duration, and one checkpoint per moment of the lesson. */
  private async checkTimes(
    tx: CheckpointTx,
    video: VideoRecord,
    timestamp: number,
    replayFrom: number,
    selfId: string | null,
  ): Promise<void> {
    if (replayFrom < 0 || replayFrom >= timestamp) {
      throw new AccessError(
        422,
        'INVALID_CHECKPOINT_TIME',
        'The replay must start before the checkpoint (replay from < timestamp).',
      );
    }
    if (video.durationSeconds === null) {
      throw new AccessError(
        422,
        'VIDEO_DURATION_REQUIRED',
        "Set the lesson's duration before adding checkpoints.",
      );
    }
    if (timestamp > video.durationSeconds) {
      throw new AccessError(
        422,
        'CHECKPOINT_OUTSIDE_VIDEO',
        `The checkpoint must lie within the lesson (${video.durationSeconds} seconds).`,
      );
    }
    const taken = (await tx.listCheckpoints([video.id])).some(
      (c) => c.id !== selfId && c.timestampSeconds === timestamp,
    );
    if (taken) {
      throw new AccessError(
        409,
        'CHECKPOINT_TIME_TAKEN',
        'This lesson already has a checkpoint at that moment.',
      );
    }
  }

  private async checkQuestion(
    tx: CheckpointTx,
    course: CourseRecord,
    questionId: string,
  ): Promise<void> {
    const [q] = await tx.findCourseQuestions(course.id, [questionId]);
    const reason = !q
      ? 'it is not a question of this course'
      : q.retired
        ? 'the question is retired'
        : q.bankArchived
          ? 'its question bank is archived'
          : null;
    if (reason) {
      throw new AccessError(
        422,
        'QUESTION_NOT_AVAILABLE',
        `This question cannot be used: ${reason}.`,
      );
    }
  }

  private async views(
    db: CheckpointReader,
    course: CourseRecord,
    checkpoints: CheckpointRecord[],
  ): Promise<CheckpointView[]> {
    const questions = await db.findCourseQuestions(
      course.id,
      checkpoints.map((c) => c.questionId),
    );
    const byId = new Map(questions.map((q) => [q.id, q]));
    return checkpoints.map((c) => {
      const q = byId.get(c.questionId);
      return {
        ...c,
        question: q ? { revision: q.revision, retired: q.retired, content: q.content } : null,
      };
    });
  }

  private async authorizeRead(
    db: CheckpointReader,
    user: AuthUser,
    videoId: string,
  ): Promise<{ course: CourseRecord; video: VideoRecord }> {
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
    return { course, video };
  }

  /**
   * content.edit_quizzes on the lesson's module (a denial is audited, best effort), then the
   * lock order used everywhere: course → version → video; the version must be DRAFT.
   */
  private async lockForEdit(
    tx: CheckpointTx,
    user: AuthUser,
    videoId: string,
    ctx: RequestContext,
  ): Promise<{ course: CourseRecord; version: VersionRecord; video: VideoRecord }> {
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
    const decision = authorizeCourse(actor, 'content.edit_quizzes', { ...resource, module });
    if (!decision.allowed) {
      await this.store.auditBestEffort({
        action: AuditAction.AccessDenied,
        actorId: user.id,
        targetType: 'video',
        targetId: videoId,
        metadata: { attempted: 'content.edit_quizzes', status: decision.status, role: user.role },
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

  private audit(
    tx: CheckpointTx,
    action: AuditActionName,
    user: AuthUser,
    checkpoint: CheckpointRecord,
    course: CourseRecord,
    version: VersionRecord,
    ctx: RequestContext,
    extra: Record<string, unknown>,
  ): Promise<void> {
    return tx.audit({
      action,
      actorId: user.id,
      targetType: 'video_checkpoint',
      targetId: checkpoint.id,
      metadata: {
        courseId: course.id,
        versionId: version.id,
        videoId: checkpoint.videoId,
        ...extra,
      },
      requestId: ctx.requestId,
      ip: ctx.ip,
    });
  }
}
