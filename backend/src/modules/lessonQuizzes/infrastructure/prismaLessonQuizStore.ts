import type { Prisma, PrismaClient } from '../../../generated/prisma/client.js';
import type { AuditInput } from '../../access/application/ports.js';
import {
  accessTxFor,
  type PrismaAccessStore,
} from '../../access/infrastructure/prismaAccessStore.js';
import type { QuestionOption } from '../../questionBanks/domain/question.js';
import type {
  LessonQuizStore,
  LessonQuizTx,
  QuizItemRecord,
  QuizKind,
  QuizQuestion,
} from '../application/ports.js';

/** Options are stored as JSON; only the known fields are copied back out (allowlist). */
const toOptions = (json: Prisma.JsonValue): QuestionOption[] =>
  (Array.isArray(json) ? json : []).map((raw) => {
    const o = raw as Record<string, unknown>;
    return {
      id: String(o.id),
      text: String(o.text),
      isCorrect: o.isCorrect === true,
      feedback: typeof o.feedback === 'string' ? o.feedback : null,
    };
  });

const toItem = (r: QuizItemRecord): QuizItemRecord => ({
  id: r.id,
  videoId: r.videoId,
  kind: r.kind,
  questionId: r.questionId,
  sequenceOrder: r.sequenceOrder,
  createdById: r.createdById,
  createdAt: r.createdAt,
});

function lessonQuizTx(db: Prisma.TransactionClient | PrismaClient): LessonQuizTx {
  return {
    ...accessTxFor(db as Prisma.TransactionClient),

    async listQuizItems(videoIds) {
      if (videoIds.length === 0) return [];
      const rows = await db.lessonQuizQuestion.findMany({
        where: { videoId: { in: [...videoIds] } },
        orderBy: [{ videoId: 'asc' }, { kind: 'asc' }, { sequenceOrder: 'asc' }],
      });
      return rows.map(toItem);
    },

    async findCourseQuestions(courseId, ids): Promise<QuizQuestion[]> {
      if (ids.length === 0) return [];
      const rows = await db.question.findMany({
        where: { id: { in: [...ids] }, courseId },
        include: { bank: { select: { archivedAt: true } }, revisions: true },
      });
      return rows.flatMap((q) => {
        const rev = q.revisions.find((r) => r.revisionNumber === q.currentRevision);
        if (!rev) return [];
        return [
          {
            id: q.id,
            courseId: q.courseId,
            revision: q.currentRevision,
            retired: q.retiredAt !== null,
            bankArchived: q.bank.archivedAt !== null,
            content: {
              type: rev.type,
              prompt: rev.prompt,
              topic: rev.topic,
              difficulty: rev.difficulty,
              explanation: rev.explanation,
              options: toOptions(rev.options),
            },
          },
        ];
      });
    },

    async replaceQuizItems(videoId, kind: QuizKind, questionIds, createdById) {
      await db.lessonQuizQuestion.deleteMany({ where: { videoId, kind } });
      if (questionIds.length > 0) {
        await db.lessonQuizQuestion.createMany({
          data: questionIds.map((questionId, i) => ({
            videoId,
            kind,
            questionId,
            sequenceOrder: i + 1,
            createdById,
          })),
        });
      }
      const rows = await db.lessonQuizQuestion.findMany({
        where: { videoId, kind },
        orderBy: { sequenceOrder: 'asc' },
      });
      return rows.map(toItem);
    },
  };
}

/** PostgreSQL adapter for lesson quizzes; the schema's lesson_quiz_guard backs every rule. */
export class PrismaLessonQuizStore implements LessonQuizStore {
  private readonly prisma: () => PrismaClient;
  private readonly access: PrismaAccessStore;

  constructor(prisma: () => PrismaClient, access: PrismaAccessStore) {
    this.prisma = prisma;
    this.access = access;
  }

  get read() {
    return lessonQuizTx(this.prisma());
  }

  transaction<T>(fn: (tx: LessonQuizTx) => Promise<T>): Promise<T> {
    return this.prisma().$transaction((tx) => fn(lessonQuizTx(tx)));
  }

  auditBestEffort(event: AuditInput): Promise<void> {
    return this.access.auditBestEffort(event);
  }
}
