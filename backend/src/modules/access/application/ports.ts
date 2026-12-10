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
  getVersion(courseId: string, versionId: string): Promise<VersionRecord | null>;
  listModules(versionId: string): Promise<ModuleRecord[]>;
  /** Modules with the given ids that belong to any version of `courseId`. */
  findModulesInCourse(courseId: string, moduleIds: readonly string[]): Promise<ModuleRecord[]>;

  getPermission(id: string): Promise<PermissionRecord | null>;
  getActivePermission(courseId: string, creatorId: string): Promise<PermissionRecord | null>;
  listPermissionsForCourse(courseId: string, includeRevoked: boolean): Promise<PermissionRecord[]>;
  listActivePermissionsForCreator(creatorId: string): Promise<PermissionRecord[]>;
  listActivePermissionsOnOwnedCourses(ownerId: string): Promise<PermissionRecord[]>;
  getModules(ids: readonly string[]): Promise<ModuleRecord[]>;

  getAssessmentConfig(versionId: string): Promise<AssessmentConfigRecord | null>;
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
  /** FOR UPDATE: serialises module ordering within a version. */
  lockVersion(courseId: string, versionId: string): Promise<VersionRecord | null>;
  lockPermission(id: string): Promise<PermissionRecord | null>;

  insertEntitlement(data: NewEntitlement): Promise<EntitlementRecord>;
  updateEntitlement(id: string, change: EntitlementStatusChange): Promise<EntitlementRecord>;

  insertCourse(data: {
    ownerId: string;
    createdById: string;
    courseCode: string;
    title: string;
    description: string | null;
  }): Promise<CourseRecord>;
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
