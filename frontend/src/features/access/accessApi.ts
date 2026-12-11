import type { Role } from '@/auth/session';
import { apiRequest, queryString } from '@/lib/api';
import type { Page } from '@/features/admin/adminApi';

/** Shapes of the Phase 2 API (docs/openapi.yaml v1.1). Dates are ISO strings. */

export interface UserSummary {
  id: string;
  displayName: string;
  email: string;
}

export type EntitlementStatus = 'PENDING' | 'ACTIVE' | 'EXPIRED' | 'REVOKED';
export type EffectiveState =
  | 'NONE'
  | 'PENDING'
  | 'NOT_YET_VALID'
  | 'ACTIVE'
  | 'EXPIRED'
  | 'REVOKED'
  | 'ACCOUNT_INACTIVE'
  | 'ROLE_NOT_ELIGIBLE';

export interface Entitlement {
  id: string;
  user: UserSummary | null;
  status: EntitlementStatus;
  effectiveStatus: EffectiveState;
  effective: boolean;
  canCreateCourse: boolean;
  canPublishCourse: boolean;
  source: 'ADMIN_AUTHORIZATION' | 'DEVELOPMENT_FIXTURE';
  validFrom: string;
  expiresAt: string | null;
  grantedAt: string;
  grantedBy: UserSummary | null;
  grantReason: string | null;
  activatedAt: string | null;
  revokedAt: string | null;
  revokedBy: UserSummary | null;
  revocationReason: string | null;
}

export interface EffectivePermissions {
  role: Role;
  accountActive: boolean;
  capabilities: string[];
  entitlement: {
    status: EffectiveState;
    effective: boolean;
    canCreateCourse: boolean;
    canPublishCourse: boolean;
    validFrom: string | null;
    expiresAt: string | null;
  };
  independentAccess: boolean;
  delegatedCourseCount: number;
  ownedCourseCount: number;
}

export type ScopeType = 'ENTIRE_COURSE' | 'SELECTED_MODULES';
export type CourseStatus = 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';

export interface PermissionFlags {
  canView: boolean;
  canEditVideos: boolean;
  canEditQuizzes: boolean;
  canSubmit: boolean;
}

export interface CreatorPermission extends PermissionFlags {
  id: string;
  courseId: string;
  courseTitle: string | null;
  courseCode: string | null;
  courseStatus: CourseStatus | null;
  creator: UserSummary | null;
  grantedBy: UserSummary | null;
  scopeType: ScopeType;
  courseVersionId: string | null;
  modules: Array<{ id: string; title: string; sequenceOrder: number }>;
  status: 'ACTIVE' | 'REVOKED';
  grantedAt: string;
  revokedAt: string | null;
  revocationReason: string | null;
  supersedesId: string | null;
}

export interface Course {
  id: string;
  ownerId: string;
  createdById: string;
  courseCode: string;
  title: string;
  description: string | null;
  status: CourseStatus;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  owner: UserSummary | null;
  access: { relation: 'OWNER' | 'DELEGATED'; actions: string[]; permission?: CreatorPermission };
  draftVersionId: string | null;
  latestVersionNumber: number | null;
}

export interface CourseModule {
  id: string;
  courseVersionId: string;
  title: string;
  description: string | null;
  sequenceOrder: number;
  /** Video lessons in order (SCRUM-17 version responses). */
  videos?: Array<{ id: string; title: string; sequenceOrder: number }>;
}

export interface CourseVersion {
  id: string;
  courseId: string;
  versionNumber: number;
  title: string;
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  publishedAt: string | null;
  modules: CourseModule[];
  restricted: boolean;
}

export interface GrantInput extends PermissionFlags {
  scopeType: ScopeType;
  courseVersionId?: string;
  moduleIds?: string[];
  reason?: string;
}

const opts = (signal?: AbortSignal) => (signal ? { signal } : {});

// ── Signed-in user ──
export const getMyPermissions = (signal?: AbortSignal) =>
  apiRequest<EffectivePermissions>('GET', '/me/permissions', opts(signal));
export const getMyEntitlements = (signal?: AbortSignal) =>
  apiRequest<{ data: Entitlement[] }>('GET', '/me/entitlements', opts(signal));
export const getMyDelegatedAccess = (signal?: AbortSignal) =>
  apiRequest<{ data: CreatorPermission[] }>('GET', '/me/creator-permissions', opts(signal));
export const getGrantedByMe = (signal?: AbortSignal) =>
  apiRequest<{ data: CreatorPermission[] }>('GET', '/me/granted-creator-permissions', opts(signal));

// ── Admin: entitlements ──
export const listEntitlements = (
  params: { status?: EntitlementStatus; userId?: string; limit?: number; cursor?: string },
  signal?: AbortSignal,
) => apiRequest<Page<Entitlement>>('GET', `/entitlements${queryString(params)}`, opts(signal));

export const getUserEntitlements = (userId: string, signal?: AbortSignal) =>
  apiRequest<{ data: Entitlement[] }>(
    'GET',
    `/users/${encodeURIComponent(userId)}/entitlements`,
    opts(signal),
  );

export function authorizeEntitlement(
  userId: string,
  body: {
    canCreateCourse: boolean;
    canPublishCourse: boolean;
    activate: boolean;
    validFrom?: string;
    expiresAt?: string | null;
    reason: string;
  },
  csrfToken: string,
) {
  return apiRequest<Entitlement>('POST', `/users/${encodeURIComponent(userId)}/entitlements`, {
    body,
    csrfToken,
  });
}

export const activateEntitlement = (id: string, reason: string, csrfToken: string) =>
  apiRequest<Entitlement>('POST', `/entitlements/${encodeURIComponent(id)}/activate`, {
    body: { reason },
    csrfToken,
  });

export const revokeEntitlement = (id: string, reason: string, csrfToken: string) =>
  apiRequest<Entitlement>('POST', `/entitlements/${encodeURIComponent(id)}/revoke`, {
    body: { reason },
    csrfToken,
  });

// ── Courses ──
export const listOwnedCourses = (
  params: { limit?: number; cursor?: string },
  signal?: AbortSignal,
) => apiRequest<Page<Course>>('GET', `/courses${queryString(params)}`, opts(signal));
export const getCourse = (id: string, signal?: AbortSignal) =>
  apiRequest<Course>('GET', `/courses/${encodeURIComponent(id)}`, opts(signal));
export const getCourseVersion = (courseId: string, versionId: string, signal?: AbortSignal) =>
  apiRequest<CourseVersion>(
    'GET',
    `/courses/${encodeURIComponent(courseId)}/versions/${encodeURIComponent(versionId)}`,
    opts(signal),
  );
export const listCourseVersions = (courseId: string, signal?: AbortSignal) =>
  apiRequest<{ data: Omit<CourseVersion, 'modules' | 'restricted'>[] }>(
    'GET',
    `/courses/${encodeURIComponent(courseId)}/versions`,
    opts(signal),
  );

export const createCourse = (
  body: { title: string; description?: string; courseCode?: string },
  csrfToken: string,
) => apiRequest<Course>('POST', '/courses', { body, csrfToken });

export const createModule = (
  courseId: string,
  versionId: string,
  body: { title: string; description?: string },
  csrfToken: string,
) =>
  apiRequest<CourseModule>(
    'POST',
    `/courses/${encodeURIComponent(courseId)}/versions/${encodeURIComponent(versionId)}/modules`,
    { body, csrfToken },
  );

// ── Final-assessment settings (SCRUM-19) ──
export type SelectionMode = 'RANDOM' | 'FIXED';
export type QuestionDifficulty = 'EASY' | 'MEDIUM' | 'HARD';

export interface AssessmentRule {
  topic: string | null;
  difficulty: QuestionDifficulty | null;
  questionCount: number;
}

export interface AssessmentSettingsInput {
  passMarkPercent: number;
  maxAttempts: number;
  questionCount: number;
  selectionMode: SelectionMode;
  questionBankId: string | null;
  rules: AssessmentRule[];
}

export interface AssessmentConfig extends AssessmentSettingsInput {
  id: string;
  courseVersionId: string;
  updatedById: string;
  createdAt: string;
  updatedAt: string;
}

const assessmentPath = (courseId: string, versionId: string) =>
  `/courses/${encodeURIComponent(courseId)}/versions/${encodeURIComponent(versionId)}/assessment-config`;

export const getAssessmentConfig = (courseId: string, versionId: string, signal?: AbortSignal) =>
  apiRequest<{ assessmentConfig: AssessmentConfig | null; editable: boolean }>(
    'GET',
    assessmentPath(courseId, versionId),
    opts(signal),
  );

export const saveAssessmentConfig = (
  courseId: string,
  versionId: string,
  body: AssessmentSettingsInput,
  csrfToken: string,
) => apiRequest<AssessmentConfig>('PUT', assessmentPath(courseId, versionId), { body, csrfToken });

// ── Delegation ──
export const searchCourseCreators = (q: string, signal?: AbortSignal) =>
  apiRequest<{ data: UserSummary[] }>(
    'GET',
    `/course-creators${queryString({ q: q || undefined, limit: 20 })}`,
    opts(signal),
  );

export const listCoursePermissions = (
  courseId: string,
  includeRevoked: boolean,
  signal?: AbortSignal,
) =>
  apiRequest<{ data: CreatorPermission[] }>(
    'GET',
    `/courses/${encodeURIComponent(courseId)}/creator-permissions${queryString({
      includeRevoked: includeRevoked ? 'true' : undefined,
    })}`,
    opts(signal),
  );

export const grantPermission = (
  courseId: string,
  body: GrantInput & { creatorId: string },
  csrfToken: string,
) =>
  apiRequest<CreatorPermission>(
    'POST',
    `/courses/${encodeURIComponent(courseId)}/creator-permissions`,
    { body, csrfToken },
  );

export const updatePermission = (id: string, body: GrantInput, csrfToken: string) =>
  apiRequest<CreatorPermission>('PATCH', `/creator-permissions/${encodeURIComponent(id)}`, {
    body,
    csrfToken,
  });

export const revokePermission = (id: string, reason: string, csrfToken: string) =>
  apiRequest<CreatorPermission>('POST', `/creator-permissions/${encodeURIComponent(id)}/revoke`, {
    body: { reason },
    csrfToken,
  });

// ── Labels ──
export const ENTITLEMENT_STATE_LABEL: Record<EffectiveState, string> = {
  NONE: 'No entitlement',
  PENDING: 'Pending',
  NOT_YET_VALID: 'Not yet valid',
  ACTIVE: 'Active',
  EXPIRED: 'Expired',
  REVOKED: 'Revoked',
  ACCOUNT_INACTIVE: 'Account inactive',
  ROLE_NOT_ELIGIBLE: 'Role not eligible',
};

export const PERMISSION_LABELS: Array<{ key: keyof PermissionFlags; label: string }> = [
  { key: 'canView', label: 'View content' },
  { key: 'canEditVideos', label: 'Create or edit videos' },
  { key: 'canEditQuizzes', label: 'Create or edit quizzes' },
  { key: 'canSubmit', label: 'Submit for review' },
];

export const COURSE_STATUS_LABEL: Record<CourseStatus, string> = {
  DRAFT: 'Draft',
  PUBLISHED: 'Published',
  ARCHIVED: 'Archived',
};
