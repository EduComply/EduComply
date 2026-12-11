/**
 * Ports for checkpoint questions at video timestamps (SCRUM-60). They extend the access ports
 * so one transaction locks course → version → video, re-checks the actor's rights, changes the
 * checkpoint and writes the audit event together.
 */
import type { AccessReader, AccessTx, AuditInput } from '../../access/application/ports.js';
import type { QuestionContent } from '../../questionBanks/domain/question.js';

export interface CheckpointRecord {
  id: string;
  videoId: string;
  /** Where the video pauses and asks the question. */
  timestampSeconds: number;
  /** Where a wrong answer replays from (before `timestampSeconds`). */
  replayFromSeconds: number;
  questionId: string;
  createdById: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface NewCheckpoint {
  videoId: string;
  timestampSeconds: number;
  replayFromSeconds: number;
  questionId: string;
  createdById: string;
}

export type CheckpointChange = Partial<
  Pick<CheckpointRecord, 'timestampSeconds' | 'replayFromSeconds' | 'questionId'>
>;

/** A question as a checkpoint sees it: its current revision and whether it may be used. */
export interface CheckpointQuestion {
  id: string;
  courseId: string;
  revision: number;
  retired: boolean;
  bankArchived: boolean;
  content: QuestionContent;
}

export interface CheckpointReader extends AccessReader {
  /** Checkpoints of these lessons, by lesson and time. */
  listCheckpoints(videoIds: readonly string[]): Promise<CheckpointRecord[]>;
  getCheckpoint(id: string): Promise<CheckpointRecord | null>;
  /** Scope filter in the query: only questions of `courseId` (others are simply absent). */
  findCourseQuestions(courseId: string, ids: readonly string[]): Promise<CheckpointQuestion[]>;
}

export interface CheckpointTx extends AccessTx, CheckpointReader {
  lockCheckpoint(id: string): Promise<CheckpointRecord | null>;
  insertCheckpoint(data: NewCheckpoint): Promise<CheckpointRecord>;
  updateCheckpoint(id: string, change: CheckpointChange): Promise<CheckpointRecord>;
  deleteCheckpoint(id: string): Promise<void>;
}

export interface CheckpointStore {
  readonly read: CheckpointReader;
  transaction<T>(fn: (tx: CheckpointTx) => Promise<T>): Promise<T>;
  /** Best-effort audit outside a transaction (a denied attempt). Never throws. */
  auditBestEffort(event: AuditInput): Promise<void>;
}
