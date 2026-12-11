import type { AccessTx, AuditInput } from '../../src/modules/access/application/ports.js';
import {
  MAX_QUIZ_QUESTIONS,
  type LessonQuizStore,
  type LessonQuizTx,
  type QuizItemRecord,
  type QuizQuestion,
} from '../../src/modules/lessonQuizzes/application/ports.js';
import { ConstraintViolation, type MemoryAccess } from './memoryAccess.js';
import type { MemoryQuestionBank } from './memoryQuestionBank.js';

let seq = 0;
const nextId = () => {
  seq += 1;
  return `${String(seq).padStart(8, '0')}-5c1d-7000-8000-${String(seq).padStart(12, '0')}`;
};

/**
 * MOCK LessonQuizStore over MemoryAccess and MemoryQuestionBank with the invariants of the
 * PostgreSQL schema (lesson_quiz_guard: draft versions only, same-course active questions from
 * an active bank; unique question and order per quiz; at most 20; cascade with the lesson).
 */
export class MemoryLessonQuiz implements LessonQuizStore {
  items: QuizItemRecord[] = [];
  readonly access: MemoryAccess;
  readonly banks: MemoryQuestionBank;

  constructor(access: MemoryAccess, banks: MemoryQuestionBank) {
    this.access = access;
    this.banks = banks;
  }

  private wrap(atx: AccessTx): LessonQuizTx {
    // Arrow functions keep `this`; the object-literal methods below rebind it.
    const access = () => this.access.state;
    const bankState = () => this.banks.state;
    const items = () => this.items;
    const setItems = (next: QuizItemRecord[]) => {
      this.items = next;
    };
    const videoExists = (id: string) => access().videos.some((v) => v.id === id);
    const draftCourseOf = (videoId: string) => {
      const video = access().videos.find((v) => v.id === videoId);
      const version = access().versions.find((v) => v.id === video?.courseVersionId);
      if (version?.status !== 'DRAFT') throw new ConstraintViolation('lesson_quiz_guard');
      return version.courseId;
    };
    const question = (id: string): QuizQuestion | null => {
      const q = bankState().questions.find((x) => x.id === id);
      if (!q) return null;
      const rev = q.revisions.find((r) => r.number === q.currentRevision)!;
      const bank = bankState().banks.find((b) => b.id === q.bankId);
      return structuredClone({
        id: q.id,
        courseId: q.courseId,
        revision: q.currentRevision,
        retired: q.retiredAt !== null,
        bankArchived: !!bank?.archivedAt,
        content: rev.content,
      });
    };
    return {
      ...atx,
      async listQuizItems(videoIds) {
        return structuredClone(
          items()
            .filter((i) => videoIds.includes(i.videoId) && videoExists(i.videoId))
            .sort(
              (a, b) =>
                a.videoId.localeCompare(b.videoId) ||
                a.kind.localeCompare(b.kind) ||
                a.sequenceOrder - b.sequenceOrder,
            ),
        );
      },
      async findCourseQuestions(courseId, ids) {
        return ids
          .map(question)
          .filter((q): q is QuizQuestion => q !== null && q.courseId === courseId);
      },
      async replaceQuizItems(videoId, kind, questionIds, createdById) {
        const courseId = draftCourseOf(videoId);
        if (questionIds.length > MAX_QUIZ_QUESTIONS) {
          throw new ConstraintViolation('lesson_quiz_question_order_chk');
        }
        if (new Set(questionIds).size !== questionIds.length) {
          throw new ConstraintViolation('lesson_quiz_question_video_id_kind_question_id_key');
        }
        for (const id of questionIds) {
          const q = question(id);
          if (!q || q.courseId !== courseId || q.retired || q.bankArchived) {
            throw new ConstraintViolation('lesson_quiz_guard');
          }
        }
        setItems(items().filter((i) => !(i.videoId === videoId && i.kind === kind)));
        const now = new Date();
        const added = questionIds.map((questionId, i) => ({
          id: nextId(),
          videoId,
          kind,
          questionId,
          sequenceOrder: i + 1,
          createdById,
          createdAt: now,
        }));
        setItems([...items(), ...added]);
        return structuredClone(added);
      },
    };
  }

  get read(): LessonQuizTx {
    return this.wrap(this.access.read);
  }

  async transaction<T>(fn: (tx: LessonQuizTx) => Promise<T>): Promise<T> {
    const snapshot = structuredClone(this.items);
    try {
      return await this.access.transaction((atx) => fn(this.wrap(atx)));
    } catch (err) {
      this.items = snapshot;
      throw err;
    }
  }

  auditBestEffort(event: AuditInput): Promise<void> {
    return this.access.auditBestEffort(event);
  }
}
