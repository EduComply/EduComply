import type { Prisma, PrismaClient } from '../../../generated/prisma/client.js';
import type { AuditInput } from '../../access/application/ports.js';
import {
  accessTxFor,
  type PrismaAccessStore,
} from '../../access/infrastructure/prismaAccessStore.js';
import type { QuestionOption } from '../../questionBanks/domain/question.js';
import type {
  CheckpointQuestion,
  CheckpointRecord,
  CheckpointStore,
  CheckpointTx,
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

const toCheckpoint = (r: CheckpointRecord): CheckpointRecord => ({
  id: r.id,
  videoId: r.videoId,
  timestampSeconds: r.timestampSeconds,
  replayFromSeconds: r.replayFromSeconds,
  questionId: r.questionId,
  createdById: r.createdById,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

function checkpointTx(db: Prisma.TransactionClient | PrismaClient): CheckpointTx {
  return {
    ...accessTxFor(db as Prisma.TransactionClient),

    async listCheckpoints(videoIds) {
      if (videoIds.length === 0) return [];
      const rows = await db.videoCheckpoint.findMany({
        where: { videoId: { in: [...videoIds] } },
        orderBy: [{ videoId: 'asc' }, { timestampSeconds: 'asc' }],
      });
      return rows.map(toCheckpoint);
    },
    async getCheckpoint(id) {
      const row = await db.videoCheckpoint.findUnique({ where: { id } });
      return row ? toCheckpoint(row) : null;
    },
    async findCourseQuestions(courseId, ids): Promise<CheckpointQuestion[]> {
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
    async lockCheckpoint(id) {
      await db.$queryRaw`SELECT id FROM "video_checkpoint" WHERE id = ${id}::uuid FOR UPDATE`;
      const row = await db.videoCheckpoint.findUnique({ where: { id } });
      return row ? toCheckpoint(row) : null;
    },
    async insertCheckpoint(data) {
      return toCheckpoint(await db.videoCheckpoint.create({ data }));
    },
    async updateCheckpoint(id, change) {
      return toCheckpoint(await db.videoCheckpoint.update({ where: { id }, data: change }));
    },
    async deleteCheckpoint(id) {
      await db.videoCheckpoint.delete({ where: { id } });
    },
  };
}

/** PostgreSQL adapter for checkpoints; the schema's checkpoint_guard backs every rule. */
export class PrismaCheckpointStore implements CheckpointStore {
  private readonly prisma: () => PrismaClient;
  private readonly access: PrismaAccessStore;

  constructor(prisma: () => PrismaClient, access: PrismaAccessStore) {
    this.prisma = prisma;
    this.access = access;
  }

  get read() {
    return checkpointTx(this.prisma());
  }

  transaction<T>(fn: (tx: CheckpointTx) => Promise<T>): Promise<T> {
    return this.prisma().$transaction((tx) => fn(checkpointTx(tx)));
  }

  auditBestEffort(event: AuditInput): Promise<void> {
    return this.access.auditBestEffort(event);
  }
}
