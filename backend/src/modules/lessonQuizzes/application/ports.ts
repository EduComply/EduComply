/**
 * Ports for lesson quizzes (SCRUM-59). They extend the access ports so one transaction locks
 * course → version → video, re-checks the actor's rights, replaces the quiz and writes the
 * audit event together.
 */
import type { AccessReader, AccessTx, AuditInput } from '../../access/application/ports.js';
import type { QuestionContent } from '../../questionBanks/domain/question.js';

export const QUIZ_KINDS = ['PRE', 'POST'] as const;
export type QuizKind = (typeof QUIZ_KINDS)[number];

/** Most questions in one PRE or POST quiz (also a CHECK in the database). */
export const MAX_QUIZ_QUESTIONS = 20;

export interface QuizItemRecord {
  id: string;
  videoId: string;
  kind: QuizKind;
  questionId: string;
  sequenceOrder: number;
  createdById: string;
  createdAt: Date;
}

/** A question as a quiz sees it: its current revision and whether it may still be added. */
export interface QuizQuestion {
  id: string;
  courseId: string;
  revision: number;
  retired: boolean;
  bankArchived: boolean;
  content: QuestionContent;
}

export interface LessonQuizReader extends AccessReader {
  /** Quiz items of these lessons, by lesson, kind and order. */
  listQuizItems(videoIds: readonly string[]): Promise<QuizItemRecord[]>;
  /** Scope filter in the query: only questions of `courseId` (others are simply absent). */
  findCourseQuestions(courseId: string, ids: readonly string[]): Promise<QuizQuestion[]>;
}

export interface LessonQuizTx extends AccessTx, LessonQuizReader {
  /** Replaces the lesson's PRE or POST quiz with `questionIds`, in that order. */
  replaceQuizItems(
    videoId: string,
    kind: QuizKind,
    questionIds: readonly string[],
    createdById: string,
  ): Promise<QuizItemRecord[]>;
}

export interface LessonQuizStore {
  readonly read: LessonQuizReader;
  transaction<T>(fn: (tx: LessonQuizTx) => Promise<T>): Promise<T>;
  /** Best-effort audit outside a transaction (a denied attempt). Never throws. */
  auditBestEffort(event: AuditInput): Promise<void>;
}
