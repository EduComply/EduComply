/**
 * SCRUM-59 — pre-video and post-video quizzes of a video lesson.
 *
 * For each lesson the Teacher (or a Course Creator with "edit quizzes") picks questions from
 * the course's question banks (SCRUM-18) for:
 *  - PRE: shown before the video; any score lets the learner continue;
 *  - POST: after (or during) the video; compared with PRE.
 *
 * Who may do what (policies.ts, unchanged):
 *  - view: `module.view` on the lesson's module (owner, or a delegate whose scope includes it);
 *  - change: `content.edit_quizzes` on the lesson's module (owner with a course-creation
 *    entitlement, or a delegate with "edit quizzes" in scope).
 * Rules: only while the version is DRAFT (409 VERSION_NOT_EDITABLE); at most 20 questions per
 * quiz, each once; only active questions of the same course from an active bank (422
 * QUESTION_NOT_AVAILABLE, each listed). The database's lesson_quiz_guard enforces the same.
 * Every change is audited in the same transaction; denied attempts best effort.
 *
 * Learner preview: `view: 'learner'` returns questions through `toLearnerQuestion`, so no
 * answer key, feedback or explanation leaves the server.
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
import { AuditAction } from '../../audit/domain/auditActions.js';
import {
  toLearnerQuestion,
  type LearnerQuestionView,
  type QuestionContent,
} from '../../questionBanks/domain/question.js';
import {
  MAX_QUIZ_QUESTIONS,
  type LessonQuizReader,
  type LessonQuizStore,
  type LessonQuizTx,
  type QuizItemRecord,
  type QuizKind,
  type QuizQuestion,
} from './ports.js';

/** Staff view of one quiz question: the current revision, with its answer key. */
export interface QuizItemView {
  questionId: string;
  order: number;
  revision: number;
  retired: boolean;
  content: QuestionContent;
}

export interface LessonQuizzesView {
  videoId: string;
  pre: QuizItemView[];
  post: QuizItemView[];
}

export interface LearnerQuizPreview {
  videoId: string;
  pre: LearnerQuestionView[];
  post: LearnerQuestionView[];
}

const notEditable = () =>
  new AccessError(
    409,
    'VERSION_NOT_EDITABLE',
    'Published versions are immutable. Create a new draft version to change quizzes.',
  );

export class LessonQuizService {
  private readonly store: LessonQuizStore;
  private readonly clock: Clock;

  constructor(store: LessonQuizStore, clock: Clock) {
    this.store = store;
    this.clock = clock;
  }

  /** Both quizzes of a lesson (staff view, with answer keys). Out of scope → 404. */
  async get(user: AuthUser, videoId: string): Promise<LessonQuizzesView> {
    const db = this.store.read;
    const { course, video } = await this.authorizeRead(db, user, videoId);
    return this.view(db, course, video);
  }

  /** What a learner would see: prompts and option texts only (no answer key). */
  async preview(user: AuthUser, videoId: string): Promise<LearnerQuizPreview> {
    const quizzes = await this.get(user, videoId);
    const learner = (items: QuizItemView[]) =>
      items.map((i) =>
        toLearnerQuestion({ id: i.questionId, revision: i.revision, content: i.content }),
      );
    return { videoId, pre: learner(quizzes.pre), post: learner(quizzes.post) };
  }

  /** Replaces the lesson's PRE or POST quiz with `questionIds`, in that order. */
  async replace(
    user: AuthUser,
    videoId: string,
    kind: QuizKind,
    questionIds: readonly string[],
    ctx: RequestContext,
  ): Promise<LessonQuizzesView> {
    if (new Set(questionIds).size !== questionIds.length) {
      throw new AccessError(
        422,
        'DUPLICATE_QUESTION',
        'Each question can appear only once in a quiz.',
      );
    }
    if (questionIds.length > MAX_QUIZ_QUESTIONS) {
      throw new AccessError(
        422,
        'TOO_MANY_QUESTIONS',
        `A quiz can have at most ${MAX_QUIZ_QUESTIONS} questions.`,
      );
    }
    return this.store.transaction(async (tx) => {
      const { course, version, video } = await this.lockForEdit(tx, user, videoId, ctx);
      const found = await tx.findCourseQuestions(course.id, questionIds);
      const byId = new Map(found.map((q) => [q.id, q]));
      const problems = questionIds.flatMap((id) => {
        const q = byId.get(id);
        const reason = !q
          ? 'not a question of this course'
          : q.retired
            ? 'the question is retired'
            : q.bankArchived
              ? 'its question bank is archived'
              : null;
        return reason ? [{ id, reason }] : [];
      });
      if (problems.length > 0) {
        throw new AccessError(
          422,
          'QUESTION_NOT_AVAILABLE',
          `Some questions cannot be used in this quiz: ${problems
            .map((p) => `${p.id} (${p.reason})`)
            .join('; ')}.`,
        );
      }
      const before = (await tx.listQuizItems([video.id]))
        .filter((i) => i.kind === kind)
        .map((i) => i.questionId);
      await tx.replaceQuizItems(video.id, kind, questionIds, user.id);
      await tx.audit({
        action: AuditAction.LessonQuizUpdated,
        actorId: user.id,
        targetType: 'video',
        targetId: video.id,
        metadata: {
          courseId: course.id,
          versionId: version.id,
          kind,
          questionIds: [...questionIds],
          previousQuestionIds: before,
        },
        requestId: ctx.requestId,
        ip: ctx.ip,
      });
      return this.view(tx, course, video);
    });
  }

  // ── helpers ──────────────────────────────────────────────────────────────────────────────

  private async view(
    db: LessonQuizReader,
    course: CourseRecord,
    video: VideoRecord,
  ): Promise<LessonQuizzesView> {
    const items = await db.listQuizItems([video.id]);
    const questions = await db.findCourseQuestions(
      course.id,
      items.map((i) => i.questionId),
    );
    const byId = new Map(questions.map((q) => [q.id, q]));
    const toView = (i: QuizItemRecord, q: QuizQuestion): QuizItemView => ({
      questionId: i.questionId,
      order: i.sequenceOrder,
      revision: q.revision,
      retired: q.retired,
      content: q.content,
    });
    const of = (kind: QuizKind) =>
      items
        .filter((i) => i.kind === kind)
        .sort((a, b) => a.sequenceOrder - b.sequenceOrder)
        .flatMap((i) => {
          const q = byId.get(i.questionId);
          return q ? [toView(i, q)] : [];
        });
    return { videoId: video.id, pre: of('PRE'), post: of('POST') };
  }

  private async authorizeRead(
    db: LessonQuizReader,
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
    tx: LessonQuizTx,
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
}
