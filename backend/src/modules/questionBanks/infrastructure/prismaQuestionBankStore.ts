import type { Prisma, PrismaClient } from '../../../generated/prisma/client.js';
import type { DbClient } from '../../../shared/infrastructure/database/prisma.js';
import { AccessError } from '../../access/application/errors.js';
import type { AuditInput, PermissionRecord } from '../../access/application/ports.js';
import {
  accessTxFor,
  type PrismaAccessStore,
} from '../../access/infrastructure/prismaAccessStore.js';
import {
  QUESTION_DIFFICULTIES,
  type QuestionContent,
  type QuestionDifficulty,
  type QuestionOption,
} from '../domain/question.js';
import type {
  QuestionBankRecord,
  QuestionBankStore,
  QuestionBankTx,
  QuestionRecord,
} from '../application/ports.js';

type RevisionRow = {
  revisionNumber: number;
  type: QuestionContent['type'];
  prompt: string;
  topic: string | null;
  difficulty: QuestionDifficulty;
  explanation: string | null;
  options: Prisma.JsonValue;
  createdById: string;
  createdAt: Date;
};

type QuestionRow = {
  id: string;
  bankId: string;
  courseId: string;
  currentRevision: number;
  createdById: string;
  retiredAt: Date | null;
  retiredById: string | null;
  createdAt: Date;
  updatedAt: Date;
  revisions: RevisionRow[];
};

const toBank = (b: QuestionBankRecord): QuestionBankRecord => ({
  id: b.id,
  courseId: b.courseId,
  name: b.name,
  description: b.description,
  createdById: b.createdById,
  archivedAt: b.archivedAt,
  archivedById: b.archivedById,
  createdAt: b.createdAt,
  updatedAt: b.updatedAt,
});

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

function toQuestion(q: QuestionRow): QuestionRecord {
  const rev = q.revisions[0];
  if (!rev || rev.revisionNumber !== q.currentRevision) {
    throw new Error(`question ${q.id}: current revision ${q.currentRevision} not loaded`);
  }
  return {
    id: q.id,
    bankId: q.bankId,
    courseId: q.courseId,
    currentRevision: q.currentRevision,
    createdById: q.createdById,
    retiredAt: q.retiredAt,
    retiredById: q.retiredById,
    createdAt: q.createdAt,
    updatedAt: q.updatedAt,
    content: {
      type: rev.type,
      prompt: rev.prompt,
      topic: rev.topic,
      difficulty: rev.difficulty,
      explanation: rev.explanation,
      options: toOptions(rev.options),
    },
    revisedById: rev.createdById,
    revisedAt: rev.createdAt,
  };
}

const revisionData = (content: QuestionContent) => ({
  type: content.type,
  prompt: content.prompt,
  topic: content.topic,
  difficulty: content.difficulty,
  explanation: content.explanation,
  options: content.options.map((o) => ({
    id: o.id,
    text: o.text,
    isCorrect: o.isCorrect,
    feedback: o.feedback,
  })) as Prisma.InputJsonArray,
});

/** Unique violation of question_bank_active_name_key (a concurrent create with the same name). */
function isNameConflict(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null;
  return (
    !!e &&
    (e.code === 'P2002' ||
      (typeof e.message === 'string' && e.message.includes('question_bank_active_name_key')))
  );
}

async function guardName<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (err) {
    if (isNameConflict(err)) {
      throw new AccessError(
        409,
        'BANK_NAME_TAKEN',
        'This course already has a question bank with that name.',
      );
    }
    throw err;
  }
}

/**
 * PostgreSQL adapter for the question bank use cases. Scope filters are part of every query
 * (bank by course, question by bank); row locks serialise concurrent changes and the schema's
 * CHECK constraints and triggers are the final guarantee.
 */
function questionBankTx(db: DbClient): QuestionBankTx {
  const access = accessTxFor(db as Prisma.TransactionClient);
  const currentRevision = (q: { currentRevision: number }) => q.currentRevision;
  // Loads each question with its current revision only.
  const withCurrent = async (rows: Array<Omit<QuestionRow, 'revisions'>>) => {
    if (rows.length === 0) return [];
    const revisions = await db.questionRevision.findMany({
      where: {
        OR: rows.map((q) => ({ questionId: q.id, revisionNumber: currentRevision(q) })),
      },
    });
    const byQuestion = new Map(revisions.map((r) => [r.questionId, r]));
    return rows.map((q) =>
      toQuestion({ ...q, revisions: byQuestion.has(q.id) ? [byQuestion.get(q.id)!] : [] }),
    );
  };

  return {
    ...access,

    async listBanks(courseId, q) {
      const rows = await db.questionBank.findMany({
        where: {
          courseId,
          ...(q.includeArchived ? {} : { archivedAt: null }),
          ...(q.cursor ? { id: { lt: q.cursor } } : {}),
        },
        orderBy: { id: 'desc' },
        take: q.limit,
      });
      return rows.map(toBank);
    },
    async getBank(courseId, bankId) {
      const b = await db.questionBank.findFirst({ where: { id: bankId, courseId } });
      return b ? toBank(b) : null;
    },
    async countActiveQuestions(bankIds) {
      if (bankIds.length === 0) return new Map();
      const rows = await db.question.groupBy({
        by: ['bankId'],
        where: { bankId: { in: [...bankIds] }, retiredAt: null },
        _count: { _all: true },
      });
      return new Map(rows.map((r) => [r.bankId, r._count._all]));
    },
    async bankStats(bankId) {
      const rows = await db.$queryRaw<
        Array<{ topic: string | null; difficulty: QuestionDifficulty; count: bigint }>
      >`
        SELECT r.topic, r.difficulty::text AS difficulty, count(*) AS count
        FROM "question" q
        JOIN "question_revision" r
          ON r.question_id = q.id AND r.revision_number = q.current_revision
        WHERE q.bank_id = ${bankId}::uuid AND q.retired_at IS NULL
        GROUP BY r.topic, r.difficulty`;
      const byTopic = new Map<string | null, number>();
      const byDifficulty = Object.fromEntries(QUESTION_DIFFICULTIES.map((d) => [d, 0])) as Record<
        QuestionDifficulty,
        number
      >;
      for (const r of rows) {
        const n = Number(r.count);
        byTopic.set(r.topic, (byTopic.get(r.topic) ?? 0) + n);
        byDifficulty[r.difficulty] += n;
      }
      return {
        byTopic: [...byTopic.entries()]
          .map(([topic, count]) => ({ topic, count }))
          .sort((a, b) => (a.topic ?? '￿').localeCompare(b.topic ?? '￿')),
        byDifficulty,
      };
    },
    async activeBankNameTaken(courseId, name, exceptBankId) {
      const rows = await db.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "question_bank"
        WHERE course_id = ${courseId}::uuid AND archived_at IS NULL
          AND lower(name) = lower(${name})
        LIMIT 2`;
      return rows.some((r) => r.id !== exceptBankId);
    },
    async listQuestions(bankId, q) {
      const filtered = q.topic !== undefined || q.difficulty !== undefined || q.type !== undefined;
      // Topic, difficulty and type belong to the current revision: filter in SQL on the join.
      const ids = filtered
        ? (
            await db.$queryRaw<Array<{ id: string }>>`
              SELECT q.id FROM "question" q
              JOIN "question_revision" r
                ON r.question_id = q.id AND r.revision_number = q.current_revision
              WHERE q.bank_id = ${bankId}::uuid
                AND (${q.includeRetired}::boolean OR q.retired_at IS NULL)
                AND (${q.topic ?? null}::text IS NULL OR lower(r.topic) = lower(${q.topic ?? null}::text))
                AND (${q.difficulty ?? null}::text IS NULL OR r.difficulty::text = ${q.difficulty ?? null}::text)
                AND (${q.type ?? null}::text IS NULL OR r.type::text = ${q.type ?? null}::text)
                AND (${q.cursor ?? null}::uuid IS NULL OR q.id < ${q.cursor ?? null}::uuid)
              ORDER BY q.id DESC
              LIMIT ${q.limit}`
          ).map((r) => r.id)
        : null;
      const rows = await db.question.findMany({
        where: ids
          ? { bankId, id: { in: ids } }
          : {
              bankId,
              ...(q.includeRetired ? {} : { retiredAt: null }),
              ...(q.cursor ? { id: { lt: q.cursor } } : {}),
            },
        orderBy: { id: 'desc' },
        take: q.limit,
      });
      return withCurrent(rows);
    },
    async getQuestion(bankId, questionId) {
      const q = await db.question.findFirst({ where: { id: questionId, bankId } });
      return q ? ((await withCurrent([q]))[0] ?? null) : null;
    },

    // ── locks ──
    async lockActivePermissionForShare(courseId, creatorId): Promise<PermissionRecord | null> {
      await db.$queryRaw`
        SELECT id FROM "course_creator_permission"
        WHERE course_id = ${courseId}::uuid AND creator_id = ${creatorId}::uuid
          AND revoked_at IS NULL
        FOR SHARE`;
      return access.getActivePermission(courseId, creatorId);
    },
    async lockBank(courseId, bankId, mode) {
      if (mode === 'update') {
        await db.$queryRaw`
          SELECT id FROM "question_bank"
          WHERE id = ${bankId}::uuid AND course_id = ${courseId}::uuid FOR UPDATE`;
      } else {
        await db.$queryRaw`
          SELECT id FROM "question_bank"
          WHERE id = ${bankId}::uuid AND course_id = ${courseId}::uuid FOR SHARE`;
      }
      return this.getBank(courseId, bankId);
    },
    async lockQuestion(bankId, questionId) {
      await db.$queryRaw`
        SELECT id FROM "question"
        WHERE id = ${questionId}::uuid AND bank_id = ${bankId}::uuid FOR UPDATE`;
      return this.getQuestion(bankId, questionId);
    },

    // ── writes ──
    insertBank(data) {
      return guardName(async () => toBank(await db.questionBank.create({ data })));
    },
    updateBank(id, change) {
      return guardName(async () =>
        toBank(await db.questionBank.update({ where: { id }, data: change })),
      );
    },
    async archiveBank(id, change) {
      return toBank(await db.questionBank.update({ where: { id }, data: change }));
    },
    async insertQuestion(data) {
      const q = await db.question.create({
        data: {
          bankId: data.bankId,
          courseId: data.courseId,
          createdById: data.createdById,
          currentRevision: 1,
        },
      });
      await db.questionRevision.create({
        data: {
          questionId: q.id,
          revisionNumber: 1,
          createdById: data.createdById,
          ...revisionData(data.content),
        },
      });
      return (await this.getQuestion(data.bankId, q.id))!;
    },
    async reviseQuestion(questionId, data) {
      await db.questionRevision.create({
        data: {
          questionId,
          revisionNumber: data.revisionNumber,
          createdById: data.createdById,
          ...revisionData(data.content),
        },
      });
      const q = await db.question.update({
        where: { id: questionId },
        data: { currentRevision: data.revisionNumber },
      });
      return (await withCurrent([q]))[0]!;
    },
    async retireQuestion(id, change) {
      const q = await db.question.update({ where: { id }, data: change });
      return (await withCurrent([q]))[0]!;
    },
  };
}

export class PrismaQuestionBankStore implements QuestionBankStore {
  private readonly prisma: () => PrismaClient;
  private readonly access: PrismaAccessStore;

  constructor(prisma: () => PrismaClient, access: PrismaAccessStore) {
    this.prisma = prisma;
    this.access = access;
  }

  get read() {
    return questionBankTx(this.prisma());
  }

  transaction<T>(fn: (tx: QuestionBankTx) => Promise<T>): Promise<T> {
    return this.prisma().$transaction((tx) => fn(questionBankTx(tx)));
  }

  auditBestEffort(event: AuditInput): Promise<void> {
    return this.access.auditBestEffort(event);
  }
}
