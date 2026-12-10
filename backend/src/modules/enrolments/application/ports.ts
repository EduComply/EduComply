/**
 * Ports for learner assignment and notifications (SCRUM-20). They extend the access ports, so
 * one transaction locks the course and the users involved, re-checks the policy, pins the
 * published version, writes the enrolments, their notifications and audit events — all of it
 * commits together or not at all (no notification for a failed assignment).
 */
import type {
  AccessReader,
  AccessTx,
  AuditInput,
  UserBrief,
  VersionRecord,
} from '../../access/application/ports.js';

export type EnrolmentStatus = 'ASSIGNED' | 'IN_PROGRESS' | 'COMPLETED' | 'WITHDRAWN';

export interface EnrolmentRecord {
  id: string;
  learnerId: string;
  courseId: string;
  courseVersionId: string;
  assignedById: string;
  assignedAt: Date;
  status: EnrolmentStatus;
  endedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type NotificationType = 'COURSE_ASSIGNED';

export interface NotificationRecord {
  id: string;
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  courseId: string | null;
  enrolmentId: string | null;
  createdAt: Date;
  readAt: Date | null;
}

/** A learner's enrolment with the course and the exact version it is pinned to. */
export interface MyCourseRecord {
  enrolment: EnrolmentRecord;
  course: { id: string; courseCode: string };
  version: Pick<VersionRecord, 'id' | 'versionNumber' | 'title' | 'description' | 'publishedAt'>;
}

export interface Page {
  limit: number;
  cursor?: string | undefined;
}

export interface NewEnrolment {
  learnerId: string;
  courseId: string;
  courseVersionId: string;
  assignedById: string;
}

export interface NewNotification {
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  courseId: string | null;
  enrolmentId: string | null;
}

export interface EnrolmentReader extends AccessReader {
  /** Active (not ended) enrolments of these learners in the course. */
  listActiveEnrolments(courseId: string, learnerIds: readonly string[]): Promise<EnrolmentRecord[]>;
  /** Scope filter in the query: only enrolments of `courseId`. Newest first by id. */
  listCourseEnrolments(courseId: string, page: Page): Promise<EnrolmentRecord[]>;
  /** Scope filter in the query: only the learner's own, not withdrawn. Newest first by id. */
  listMyCourses(learnerId: string, page: Page): Promise<MyCourseRecord[]>;
  /** Scope filter in the query: only the user's own notifications. Newest first by id. */
  listNotifications(
    userId: string,
    query: Page & { unreadOnly: boolean },
  ): Promise<NotificationRecord[]>;
  countUnreadNotifications(userId: string): Promise<number>;
  /** Active LEARNER accounts by name or email. */
  searchLearners(q: string | undefined, limit: number): Promise<UserBrief[]>;
}

export interface EnrolmentTx extends AccessTx, EnrolmentReader {
  /**
   * The course's PUBLISHED version (the highest number if, unexpectedly, several are), read
   * FOR SHARE: it cannot be archived by a concurrent publish until the assignment commits.
   */
  lockPublishedVersion(courseId: string): Promise<VersionRecord | null>;
  /**
   * Inserts the enrolments; a row that would make a second active enrolment for the same
   * learner and course (a concurrent duplicate) is skipped, not an error. Returns only the rows
   * actually inserted.
   */
  insertEnrolments(rows: readonly NewEnrolment[]): Promise<EnrolmentRecord[]>;
  insertNotifications(rows: readonly NewNotification[]): Promise<NotificationRecord[]>;
  /** FOR UPDATE; null unless the notification belongs to `userId`. */
  lockNotification(userId: string, id: string): Promise<NotificationRecord | null>;
  markNotificationRead(id: string, readAt: Date): Promise<NotificationRecord>;
}

export interface EnrolmentStore {
  readonly read: EnrolmentReader;
  transaction<T>(fn: (tx: EnrolmentTx) => Promise<T>): Promise<T>;
  /** Best-effort audit outside a transaction (a denied attempt). Never throws. */
  auditBestEffort(event: AuditInput): Promise<void>;
}
