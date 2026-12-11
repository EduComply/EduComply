import type { AccessTx, AuditInput } from '../../src/modules/access/application/ports.js';
import type {
  QuestionBankRecord,
  QuestionBankStore,
  QuestionBankTx,
  QuestionRecord,
} from '../../src/modules/questionBanks/application/ports.js';
import {
  QUESTION_DIFFICULTIES,
  validateQuestionContent,
  type QuestionContent,
  type QuestionDifficulty,
} from '../../src/modules/questionBanks/domain/question.js';
import { ConstraintViolation, type MemoryAccess } from './memoryAccess.js';

interface StoredRevision {
  number: number;
  content: QuestionContent;
  createdById: string;
  createdAt: Date;
}

interface StoredQuestion extends Omit<QuestionRecord, 'content' | 'revisedById' | 'revisedAt'> {
  revisions: StoredRevision[];
}

interface BankState {
  banks: QuestionBankRecord[];
  questions: StoredQuestion[];
}

let seq = 0;
const nextId = () => {
  seq += 1;
  // Time-ordered like UUID v7, so "newest first" sorting by id works.
  return `${String(seq).padStart(8, '0')}-9b1d-7000-8000-${String(seq).padStart(12, '0')}`;
};

const view = (q: StoredQuestion): QuestionRecord => {
  const rev = q.revisions.find((r) => r.number === q.currentRevision)!;
  return structuredClone({
    id: q.id,
    bankId: q.bankId,
    courseId: q.courseId,
    currentRevision: q.currentRevision,
    createdById: q.createdById,
    retiredAt: q.retiredAt,
    retiredById: q.retiredById,
    createdAt: q.createdAt,
    updatedAt: q.updatedAt,
    content: rev.content,
    revisedById: rev.createdById,
    revisedAt: rev.createdAt,
  });
};

/**
 * MOCK QuestionBankStore over MemoryAccess with the invariants of the PostgreSQL schema
 * (unique active bank name per course, answer-key rules, append-only revisions, read-only
 * archived banks and retired questions). A failed transaction restores both stores.
 */
export class MemoryQuestionBank implements QuestionBankStore {
  state: BankState = { banks: [], questions: [] };
  readonly access: MemoryAccess;

  constructor(access: MemoryAccess) {
    this.access = access;
  }

  /** Test helper: every revision of a question, oldest first. */
  revisions(questionId: string): StoredRevision[] {
    return structuredClone(this.state.questions.find((q) => q.id === questionId)!.revisions);
  }

  private wrap(atx: AccessTx): QuestionBankTx {
    const s = () => this.state;
    const bank = (courseId: string, bankId: string) =>
      s().banks.find((b) => b.id === bankId && b.courseId === courseId) ?? null;
    const question = (bankId: string, id: string) =>
      s().questions.find((q) => q.id === id && q.bankId === bankId) ?? null;
    const writable = (bankId: string) => {
      const b = s().banks.find((x) => x.id === bankId);
      if (!b || b.archivedAt) throw new ConstraintViolation('question_guard archived bank');
    };
    const checked = (content: QuestionContent) => {
      if (validateQuestionContent(content).length) {
        throw new ConstraintViolation('question_revision_options_chk');
      }
      return structuredClone(content);
    };
    const nameTaken = (courseId: string, name: string, except?: string) =>
      s().banks.some(
        (b) =>
          b.courseId === courseId &&
          !b.archivedAt &&
          b.id !== except &&
          b.name.toLowerCase() === name.toLowerCase(),
      );

    return {
      ...atx,
      async listBanks(courseId, q) {
        return structuredClone(
          s()
            .banks.filter((b) => b.courseId === courseId && (q.includeArchived || !b.archivedAt))
            .sort((a, b) => b.id.localeCompare(a.id))
            .filter((b) => !q.cursor || b.id < q.cursor)
            .slice(0, q.limit),
        );
      },
      async getBank(courseId, bankId) {
        const b = bank(courseId, bankId);
        return b ? structuredClone(b) : null;
      },
      async countActiveQuestions(bankIds) {
        const out = new Map<string, number>();
        for (const q of s().questions) {
          if (bankIds.includes(q.bankId) && !q.retiredAt) {
            out.set(q.bankId, (out.get(q.bankId) ?? 0) + 1);
          }
        }
        return out;
      },
      async bankStats(bankId) {
        const byTopic = new Map<string | null, number>();
        const byDifficulty = Object.fromEntries(QUESTION_DIFFICULTIES.map((d) => [d, 0])) as Record<
          QuestionDifficulty,
          number
        >;
        for (const q of s().questions.filter((x) => x.bankId === bankId && !x.retiredAt)) {
          const c = view(q).content;
          byTopic.set(c.topic, (byTopic.get(c.topic) ?? 0) + 1);
          byDifficulty[c.difficulty] += 1;
        }
        return {
          byTopic: [...byTopic.entries()]
            .map(([topic, count]) => ({ topic, count }))
            .sort((a, b) => (a.topic ?? '￿').localeCompare(b.topic ?? '￿')),
          byDifficulty,
        };
      },
      async activeBankNameTaken(courseId, name, except) {
        return nameTaken(courseId, name, except);
      },
      async listQuestions(bankId, q) {
        return s()
          .questions.filter((x) => x.bankId === bankId && (q.includeRetired || !x.retiredAt))
          .map(view)
          .filter(
            (x) =>
              (!q.topic || x.content.topic?.toLowerCase() === q.topic.toLowerCase()) &&
              (!q.difficulty || x.content.difficulty === q.difficulty) &&
              (!q.type || x.content.type === q.type),
          )
          .sort((a, b) => b.id.localeCompare(a.id))
          .filter((x) => !q.cursor || x.id < q.cursor)
          .slice(0, q.limit);
      },
      async getQuestion(bankId, id) {
        const q = question(bankId, id);
        return q ? view(q) : null;
      },
      async lockActivePermissionForShare(courseId, creatorId) {
        return atx.getActivePermission(courseId, creatorId);
      },
      async lockBank(courseId, bankId) {
        const b = bank(courseId, bankId);
        return b ? structuredClone(b) : null;
      },
      async lockQuestion(bankId, id) {
        const q = question(bankId, id);
        return q ? view(q) : null;
      },
      async insertBank(data) {
        const course = await atx.getCourse(data.courseId);
        if (!course || course.status === 'ARCHIVED') {
          throw new ConstraintViolation('question_bank_guard');
        }
        if (nameTaken(data.courseId, data.name)) {
          throw new ConstraintViolation('question_bank_active_name_key');
        }
        const now = new Date();
        const row: QuestionBankRecord = {
          id: nextId(),
          ...data,
          archivedAt: null,
          archivedById: null,
          createdAt: now,
          updatedAt: now,
        };
        s().banks.push(row);
        return structuredClone(row);
      },
      async updateBank(id, change) {
        const row = s().banks.find((b) => b.id === id);
        if (!row || row.archivedAt) throw new ConstraintViolation('question_bank_guard');
        if (change.name !== undefined && nameTaken(row.courseId, change.name, id)) {
          throw new ConstraintViolation('question_bank_active_name_key');
        }
        Object.assign(row, change, { updatedAt: new Date() });
        return structuredClone(row);
      },
      async archiveBank(id, change) {
        const row = s().banks.find((b) => b.id === id);
        if (!row || row.archivedAt) throw new ConstraintViolation('question_bank_guard');
        Object.assign(row, change, { updatedAt: new Date() });
        return structuredClone(row);
      },
      async insertQuestion(data) {
        writable(data.bankId);
        const now = new Date();
        const row: StoredQuestion = {
          id: nextId(),
          bankId: data.bankId,
          courseId: data.courseId,
          currentRevision: 1,
          createdById: data.createdById,
          retiredAt: null,
          retiredById: null,
          createdAt: now,
          updatedAt: now,
          revisions: [
            {
              number: 1,
              content: checked(data.content),
              createdById: data.createdById,
              createdAt: now,
            },
          ],
        };
        s().questions.push(row);
        return view(row);
      },
      async reviseQuestion(id, data) {
        const row = s().questions.find((q) => q.id === id);
        if (!row || row.retiredAt) throw new ConstraintViolation('question_revision_guard');
        writable(row.bankId);
        if (data.revisionNumber !== row.revisions.length + 1) {
          throw new ConstraintViolation('question_revision_guard numbering');
        }
        const now = new Date();
        row.revisions.push({
          number: data.revisionNumber,
          content: checked(data.content),
          createdById: data.createdById,
          createdAt: now,
        });
        row.currentRevision = data.revisionNumber;
        row.updatedAt = now;
        return view(row);
      },
      async retireQuestion(id, change) {
        const row = s().questions.find((q) => q.id === id);
        if (!row || row.retiredAt) throw new ConstraintViolation('question_guard retired');
        writable(row.bankId);
        Object.assign(row, change, { updatedAt: new Date() });
        return view(row);
      },
    };
  }

  get read(): QuestionBankTx {
    return this.wrap(this.access.read);
  }

  async transaction<T>(fn: (tx: QuestionBankTx) => Promise<T>): Promise<T> {
    const snapshot = structuredClone(this.state);
    try {
      return await this.access.transaction((atx) => fn(this.wrap(atx)));
    } catch (err) {
      this.state = snapshot;
      throw err;
    }
  }

  auditBestEffort(event: AuditInput): Promise<void> {
    return this.access.auditBestEffort(event);
  }
}
