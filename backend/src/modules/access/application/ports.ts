/**
 * Ports for course ownership, delegation and entitlement use cases. PostgreSQL (Prisma) in the
 * app, in-memory in tests. Every method that changes data is only reachable inside
 * AccessStore.transaction, so a change and its audit event commit together.
 */
import type { AuditActionName } from '../../audit/domain/auditActions.js';
import type { StoredRoleName } from '../../users/domain/roles.js';
import type {
  EntitlementRecord,
  EntitlementSource,
  EntitlementStatus,
} from '../domain/entitlements.js';
import type { CourseStatus, ScopeType } from '../domain/policies.js';
import type { AssessmentSettings } from '../../courses/domain/assessmentConfig.js';

export interface UserBrief {
  id: string;
  email: string;
  fullName: string;
  role: StoredRoleName;
  isActive: boolean;
}

export interface CourseRecord {
  id: string;
  ownerId: string;
  createdById: string;
  courseCode: string;
  title: string;
  description: string | null;
  status: CourseStatus;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type VersionStatus = 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';

export interface VersionRecord {
  id: string;
  courseId: string;
  versionNumber: number;
  title: string;
  description: string | null;
  status: VersionStatus;
  contentHash: string | null;
  createdById: string;
  createdAt: Date;
  updatedAt: Date;
  publishedAt: Date | null;
}

/** SCRUM-58: publishing a draft and archiving the previously published version. */
export type VersionStatusChange =
  { status: 'PUBLISHED'; publishedAt: Date; contentHash: string } | { status: 'ARCHIVED' };

export interface ModuleRecord {
  id: string;
  courseVersionId: string;
  title: string;
  description: string | null;
  sequenceOrder: number;
  createdById: string;
  createdAt: Date;
  updatedAt: Date;
}

/** SCRUM-17: editable course fields; owner and creator never change here (course_guard). */
export type CourseChange = Partial<
  Pick<CourseRecord, 'title' | 'description' | 'status' | 'archivedAt'>
>;

/** SCRUM-17: a video lesson inside a module of a course version (ER v4 VIDEO). */
export interface VideoRecord {
  id: string;
  courseVersionId: string;
  moduleId: string;
  title: string;
  description: string | null;
  sequenceOrder: number;
  durationSeconds: number | null;
  /** Video reference (object key or URL); null until a video is attached. */
  storageKey: string | null;
  requiredWatchPercent: number;
  createdById: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface NewVideo {
  courseVersionId: string;
  moduleId: string;
  title: string;
  description: string | null;
  sequenceOrder: number;
  durationSeconds: number | null;
  storageKey: string | null;
  requiredWatchPercent: number;
  createdById: string;
}

export type VideoChange = Partial<
  Pick<
    VideoRecord,
    'title' | 'description' | 'durationSeconds' | 'storageKey' | 'requiredWatchPercent'
  >
>;

/** SCRUM-61: review state of a sensitive segment. Learners only ever see APPROVED. */
export type SegmentStatus = 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED';

/** SCRUM-61: a sensitive part [start, end) of a video lesson, with a warning for learners. */
export interface SegmentRecord {
  id: string;
  videoId: string;
  startSeconds: number;
  endSeconds: number;
  warningText: string;
  status: SegmentStatus;
  /** The Teacher's comment when the segment was rejected. */
  reviewComment: string | null;
  createdById: string;
  approvedById: string | null;
  approvedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface NewSegment {
  videoId: string;
  startSeconds: number;
  endSeconds: number;
  warningText: string;
  status: SegmentStatus;
  approvedById: string | null;
  approvedAt: Date | null;
  createdById: string;
}

export type SegmentChange = Partial<
  Pick<
    SegmentRecord,
    | 'startSeconds'
    | 'endSeconds'
    | 'warningText'
    | 'status'
    | 'reviewComment'
    | 'approvedById'
    | 'approvedAt'
  >
>;

export interface PermissionRecord {
  id: string;
  courseId: string;
  creatorId: string;
  grantedById: string;
  canView: boolean;
  canEditVideos: boolean;
  canEditQuizzes: boolean;
  canSubmit: boolean;
  scopeType: ScopeType;
  courseVersionId: string | null;
  moduleIds: string[];
  grantedAt: Date;
  revokedAt: Date | null;
  revokedById: string | null;
  revocationReason: string | null;
  supersedesId: string | null;
}

/** Final-assessment settings of one course version (SCRUM-19). One row per version. */
export interface AssessmentConfigRecord extends AssessmentSettings {
  id: string;
  courseVersionId: string;
  updatedById: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface AuditInput {
  action: AuditActionName;
  actorId: string | null;
  targetType: string;
  targetId: string;
  reason?: string | null | undefined;
  metadata?: Record<string, unknown> | undefined;
  requestId?: string | undefined;
  ip?: string | undefined;
}

export interface NewEntitlement {
  userId: string;
  grantedById: string | null;
  source: EntitlementSource;
  canCreateCourse: boolean;
  canPublishCourse: boolean;
  status: 'PENDING' | 'ACTIVE';
  validFrom: Date;
  expiresAt: Date | null;
  grantReason: string | null;
  activatedAt: Date | null;
  activatedById: string | null;
}

export interface EntitlementStatusChange {
  status: EntitlementStatus;
  activatedAt?: Date;
  activatedById?: string | null;
  revokedAt?: Date;
  revokedById?: string | null;
  revocationReason?: string;
}

export interface NewPermission {
  courseId: string;
  creatorId: string;
  grantedById: string;
  canView: boolean;
  canEditVideos: boolean;
  canEditQuizzes: boolean;
  canSubmit: boolean;
  scopeType: ScopeType;
  courseVersionId: string | null;
  moduleIds: string[];
  supersedesId: string | null;
}

export interface EntitlementQuery {
  status?: EntitlementStatus | undefined;
  userId?: string | undefined;
  limit: number;
  cursor?: string | undefined;
}

/** Data access used by the access and course use cases. */
export interface AccessReader {
  getUser(id: string): Promise<UserBrief | null>;
  getUsers(ids: readonly string[]): Promise<UserBrief[]>;
  searchCourseCreators(q: string | undefined, limit: number): Promise<UserBrief[]>;

  listEntitlements(userId: string): Promise<EntitlementRecord[]>;
  getEntitlement(id: string): Promise<EntitlementRecord | null>;
  searchEntitlements(query: EntitlementQuery): Promise<EntitlementRecord[]>;

  getCourse(id: string): Promise<CourseRecord | null>;
  getCourses(ids: readonly string[]): Promise<CourseRecord[]>;
  /** Scope filter in the query: only courses owned by `ownerId`. Newest first by id. */
  listOwnedCourses(ownerId: string, limit: number, cursor?: string): Promise<CourseRecord[]>;
  countOwnedCourses(ownerId: string): Promise<number>;
  courseCodeExists(code: string): Promise<boolean>;
  listVersions(courseId: string): Promise<VersionRecord[]>;
  /** Versions of several courses in one query (GET /courses list, review finding F-13). */
  listVersionsForCourses(courseIds: readonly string[]): Promise<VersionRecord[]>;
  getVersion(courseId: string, versionId: string): Promise<VersionRecord | null>;
  getVersionById(versionId: string): Promise<VersionRecord | null>;
  listModules(versionId: string): Promise<ModuleRecord[]>;
  /** Modules with the given ids that belong to any version of `courseId`. */
  findModulesInCourse(courseId: string, moduleIds: readonly string[]): Promise<ModuleRecord[]>;

  getPermission(id: string): Promise<PermissionRecord | null>;
  getActivePermission(courseId: string, creatorId: string): Promise<PermissionRecord | null>;
  listPermissionsForCourse(courseId: string, includeRevoked: boolean): Promise<PermissionRecord[]>;

  getAssessmentConfig(versionId: string): Promise<AssessmentConfigRecord | null>;
  listActivePermissionsForCreator(creatorId: string): Promise<PermissionRecord[]>;
  listActivePermissionsOnOwnedCourses(ownerId: string): Promise<PermissionRecord[]>;
  getModules(ids: readonly string[]): Promise<ModuleRecord[]>;

  /** Videos of the given modules, ordered by module and sequence order. */
  listVideos(moduleIds: readonly string[]): Promise<VideoRecord[]>;
  getVideo(id: string): Promise<VideoRecord | null>;
  /** SCRUM-61: segments of these lessons, ordered by video then start time. */
  listSegments(videoIds: readonly string[]): Promise<SegmentRecord[]>;
  getSegment(id: string): Promise<SegmentRecord | null>;
}

export interface AccessTx extends AccessReader {
  /** SELECT … FOR UPDATE on the user row: serialises entitlement changes per user. */
  lockUser(id: string): Promise<UserBrief | null>;
  /**
   * SELECT … FOR SHARE on several user rows (in id order, so concurrent callers cannot
   * deadlock). Conflicts with a concurrent role or status UPDATE of the same rows, so the
   * returned roles stay current until the transaction ends.
   */
  lockUsersForShare(ids: readonly string[]): Promise<UserBrief[]>;
  lockEntitlement(id: string): Promise<EntitlementRecord | null>;
  /** FOR SHARE: the course cannot change owner/status while a grant is being written. */
  lockCourse(id: string): Promise<CourseRecord | null>;
  /** FOR UPDATE: serialises changes to the course row itself (edit, archive). */
  lockCourseForUpdate(id: string): Promise<CourseRecord | null>;
  /** FOR UPDATE: serialises module ordering within a version. */
  lockVersion(courseId: string, versionId: string): Promise<VersionRecord | null>;
  lockPermission(id: string): Promise<PermissionRecord | null>;
  /** FOR UPDATE on the module: serialises video ordering within the module. */
  lockModule(versionId: string, moduleId: string): Promise<ModuleRecord | null>;
  lockVideo(id: string): Promise<VideoRecord | null>;
  lockSegment(id: string): Promise<SegmentRecord | null>;

  insertEntitlement(data: NewEntitlement): Promise<EntitlementRecord>;
  updateEntitlement(id: string, change: EntitlementStatusChange): Promise<EntitlementRecord>;

  insertCourse(data: {
    ownerId: string;
    createdById: string;
    courseCode: string;
    title: string;
    description: string | null;
  }): Promise<CourseRecord>;
  /** SCRUM-58: DRAFT → PUBLISHED, or PUBLISHED → ARCHIVED (course_version_guard). */
  updateVersionStatus(id: string, change: VersionStatusChange): Promise<VersionRecord>;
  insertVersion(data: {
    courseId: string;
    versionNumber: number;
    title: string;
    description: string | null;
    createdById: string;
  }): Promise<VersionRecord>;
  insertModule(data: {
    courseVersionId: string;
    title: string;
    description: string | null;
    sequenceOrder: number;
    createdById: string;
  }): Promise<ModuleRecord>;

  updateCourse(id: string, change: CourseChange): Promise<CourseRecord>;
  insertVideo(data: NewVideo): Promise<VideoRecord>;
  updateVideo(id: string, change: VideoChange): Promise<VideoRecord>;
  deleteVideo(id: string): Promise<void>;
  insertSegment(data: NewSegment): Promise<SegmentRecord>;
  updateSegment(id: string, change: SegmentChange): Promise<SegmentRecord>;
  deleteSegment(id: string): Promise<void>;
  /** Sets sequence_order = position + 1 for the ids, in the order given (all of one module). */
  reorderVideos(moduleId: string, orderedIds: readonly string[]): Promise<void>;

  insertPermission(data: NewPermission): Promise<PermissionRecord>;
  revokePermission(
    id: string,
    change: { revokedAt: Date; revokedById: string | null; reason: string },
  ): Promise<PermissionRecord>;

  /** Creates or replaces the version's assessment settings (rules replaced as a whole). */
  saveAssessmentConfig(
    data: AssessmentSettings & { courseVersionId: string; updatedById: string },
  ): Promise<AssessmentConfigRecord>;

  audit(event: AuditInput): Promise<void>;
}

export interface AccessStore {
  /** Non-transactional reads. */
  readonly read: AccessReader;
  transaction<T>(fn: (tx: AccessTx) => Promise<T>): Promise<T>;
  /** Best-effort audit outside a transaction (e.g. a denied attempt). Never throws. */
  auditBestEffort(event: AuditInput): Promise<void>;
}

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };
