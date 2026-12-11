/**
 * Ports for content submission and Teacher review (SCRUM-57). They extend the access ports, so
 * one transaction locks the course, the users and the grant involved, the version and the
 * video, re-checks the policy and the revision, writes the new review state, the history row
 * and the audit event — all of it commits together or not at all.
 */
import type {
  AccessReader,
  AccessTx,
  AuditInput,
  PermissionRecord,
} from '../../access/application/ports.js';
import type { ReviewState } from '../domain/reviewWorkflow.js';

export interface VideoReviewRecord {
  videoId: string;
  courseVersionId: string;
  state: ReviewState;
  revision: number;
  submittedRevision: number | null;
  approvedRevision: number | null;
  submittedById: string | null;
  submittedAt: Date | null;
  updatedAt: Date;
}

export type ReviewAction =
  'SUBMITTED' | 'APPROVED' | 'APPROVED_WITHOUT_REVIEW' | 'CHANGES_REQUESTED';

export interface ReviewEventRecord {
  id: string;
  videoId: string;
  courseId: string;
  courseVersionId: string;
  revision: number;
  action: ReviewAction;
  actorId: string;
  comment: string | null;
  createdAt: Date;
}

/** A review row with the video it belongs to (queue and submission lists). */
export interface ReviewItemRecord extends VideoReviewRecord {
  video: { id: string; title: string; moduleId: string; sequenceOrder: number };
}

export interface ReviewListQuery {
  states: readonly ReviewState[];
  limit: number;
  /** Video id of the last item of the previous page (newest first by video id). */
  cursor?: string | undefined;
}

export interface ContentReviewReader extends AccessReader {
  getVideoReview(videoId: string): Promise<VideoReviewRecord | null>;
  /** Review rows of every video of the given versions (publish check, queue). */
  listVersionReviews(versionIds: readonly string[]): Promise<VideoReviewRecord[]>;
  /** Scope filter in the query: only videos of these versions, in these states. */
  listReviewItems(
    versionIds: readonly string[],
    query: ReviewListQuery,
  ): Promise<ReviewItemRecord[]>;
  /** Scope filter in the query: only reviews submitted by `userId`, in these courses' versions. */
  listSubmissions(
    userId: string,
    versionIds: readonly string[],
    query: ReviewListQuery,
  ): Promise<ReviewItemRecord[]>;
  /** History of one video, oldest first. */
  listReviewEvents(videoId: string): Promise<ReviewEventRecord[]>;
  /** The newest event of each video. */
  latestReviewEvents(videoIds: readonly string[]): Promise<Map<string, ReviewEventRecord>>;
}

export interface ContentReviewTx extends AccessTx, ContentReviewReader {
  /** The actor's ACTIVE grant, read FOR SHARE: a concurrent revoke waits for this change. */
  lockActivePermissionForShare(
    courseId: string,
    creatorId: string,
  ): Promise<PermissionRecord | null>;
  /** FOR UPDATE: serialises submit, review and content edits of one video. */
  lockVideoReview(videoId: string): Promise<VideoReviewRecord | null>;
  saveVideoReview(
    videoId: string,
    change: Pick<VideoReviewRecord, 'state' | 'submittedRevision' | 'approvedRevision'> &
      Partial<Pick<VideoReviewRecord, 'submittedById' | 'submittedAt'>>,
  ): Promise<VideoReviewRecord>;
  insertReviewEvent(data: Omit<ReviewEventRecord, 'id' | 'createdAt'>): Promise<ReviewEventRecord>;
}

export interface ContentReviewStore {
  readonly read: ContentReviewReader;
  transaction<T>(fn: (tx: ContentReviewTx) => Promise<T>): Promise<T>;
  /** Best-effort audit outside a transaction (a denied attempt). Never throws. */
  auditBestEffort(event: AuditInput): Promise<void>;
}
