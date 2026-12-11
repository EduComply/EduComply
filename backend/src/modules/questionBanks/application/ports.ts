/**
 * Ports for the question bank use cases (SCRUM-18). They extend the access ports, so one
 * transaction locks the course and users, re-reads the actor's grant, changes the bank and
 * writes the audit event: all of it commits together or not at all.
 */
import type {
  AccessReader,
  AccessTx,
  AuditInput,
  PermissionRecord,
} from '../../access/application/ports.js';
import type { QuestionContent, QuestionDifficulty, QuestionType } from '../domain/question.js';

export interface QuestionBankRecord {
  id: string;
  courseId: string;
  name: string;
  description: string | null;
  createdById: string;
  archivedAt: Date | null;
  archivedById: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** A question with the content of its current revision. */
export interface QuestionRecord {
  id: string;
  bankId: string;
  courseId: string;
  currentRevision: number;
  createdById: string;
  retiredAt: Date | null;
  retiredById: string | null;
  createdAt: Date;
  updatedAt: Date;
  content: QuestionContent;
  /** Author of the current revision. */
  revisedById: string;
  revisedAt: Date;
}

export interface BankListQuery {
  includeArchived: boolean;
  limit: number;
  cursor?: string | undefined;
}

export interface QuestionListQuery {
  topic?: string | undefined;
  difficulty?: QuestionDifficulty | undefined;
  type?: QuestionType | undefined;
  includeRetired: boolean;
  limit: number;
  cursor?: string | undefined;
}

export interface BankStats {
  /** Active questions per topic (null = no topic), by the current revision. */
  byTopic: Array<{ topic: string | null; count: number }>;
  byDifficulty: Record<QuestionDifficulty, number>;
}

export interface QuestionBankReader extends AccessReader {
  /** Scope filter in the query: only banks of `courseId`. Newest first by id. */
  listBanks(courseId: string, query: BankListQuery): Promise<QuestionBankRecord[]>;
  /** Null when the bank does not exist or belongs to another course. */
  getBank(courseId: string, bankId: string): Promise<QuestionBankRecord | null>;
  /** Active (not retired) questions per bank. */
  countActiveQuestions(bankIds: readonly string[]): Promise<Map<string, number>>;
  bankStats(bankId: string): Promise<BankStats>;
  activeBankNameTaken(courseId: string, name: string, exceptBankId?: string): Promise<boolean>;
  /** Scope filter in the query: only questions of `bankId`. Newest first by id. */
  listQuestions(bankId: string, query: QuestionListQuery): Promise<QuestionRecord[]>;
  /** Null when the question does not exist or belongs to another bank. */
  getQuestion(bankId: string, questionId: string): Promise<QuestionRecord | null>;
}

export interface QuestionBankTx extends AccessTx, QuestionBankReader {
  /**
   * The actor's ACTIVE grant on the course, read FOR SHARE: a concurrent revoke (an UPDATE of
   * the same row) waits until this transaction ends, so a change is never written on a grant
   * that was revoked meanwhile.
   */
  lockActivePermissionForShare(
    courseId: string,
    creatorId: string,
  ): Promise<PermissionRecord | null>;
  /** FOR UPDATE ('update': metadata, archive) or FOR SHARE ('share': adding questions). */
  lockBank(
    courseId: string,
    bankId: string,
    mode: 'share' | 'update',
  ): Promise<QuestionBankRecord | null>;
  /** FOR UPDATE: serialises revisions and retiring of one question. */
  lockQuestion(bankId: string, questionId: string): Promise<QuestionRecord | null>;

  insertBank(data: {
    courseId: string;
    name: string;
    description: string | null;
    createdById: string;
  }): Promise<QuestionBankRecord>;
  updateBank(
    id: string,
    change: { name?: string; description?: string | null },
  ): Promise<QuestionBankRecord>;
  archiveBank(
    id: string,
    change: { archivedAt: Date; archivedById: string },
  ): Promise<QuestionBankRecord>;

  /** Inserts the question and its revision 1. */
  insertQuestion(data: {
    bankId: string;
    courseId: string;
    createdById: string;
    content: QuestionContent;
  }): Promise<QuestionRecord>;
  /** Appends revision `revisionNumber` and makes it current. */
  reviseQuestion(
    questionId: string,
    data: { revisionNumber: number; createdById: string; content: QuestionContent },
  ): Promise<QuestionRecord>;
  retireQuestion(
    id: string,
    change: { retiredAt: Date; retiredById: string },
  ): Promise<QuestionRecord>;
}

export interface QuestionBankStore {
  readonly read: QuestionBankReader;
  transaction<T>(fn: (tx: QuestionBankTx) => Promise<T>): Promise<T>;
  /** Best-effort audit outside a transaction (a denied attempt). Never throws. */
  auditBestEffort(event: AuditInput): Promise<void>;
}
