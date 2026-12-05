/**
 * Application roles. Stored in the ROLE table; one role per user (ER v4: USER.role_id).
 *
 * The four primary roles confirmed by the client (feedback summary, 6 Nov 2026):
 *   ADMIN, TEACHER, COURSE_CREATOR, LEARNER.
 * Teacher-delegated and Admin-authorized (independent) Course Creators share the single
 * COURSE_CREATOR role; the two access mechanisms are separate records (delegated
 * permissions and access entitlements), never separate roles.
 *
 * USER.user_type (STUDENT / STAFF) is institutional affiliation and is never used for
 * authorization.
 */
export const ROLE_NAMES = ['ADMIN', 'TEACHER', 'COURSE_CREATOR', 'LEARNER'] as const;

export type RoleName = (typeof ROLE_NAMES)[number];

/**
 * Legacy Sprint 1 roles. REVIEWER rows and any accounts holding it are preserved (never
 * deleted or auto-promoted); the role can no longer be assigned. Existing REVIEWER accounts
 * keep their Sprint 1 read-only access until an administrator reassigns them (client
 * decision; see `npm run db:legacy-roles`). AUDITOR was only ever proposed in the API design
 * and never existed in the database.
 */
export const LEGACY_ROLE_NAMES = ['REVIEWER'] as const;

export type LegacyRoleName = (typeof LEGACY_ROLE_NAMES)[number];

/** Any role a stored user can hold (assignable or legacy). */
export type StoredRoleName = RoleName | LegacyRoleName;

export const ALL_ROLE_NAMES: readonly StoredRoleName[] = [...ROLE_NAMES, ...LEGACY_ROLE_NAMES];

export const ROLE_DESCRIPTIONS: Record<StoredRoleName, string> = {
  ADMIN: 'Users, roles, account status, access entitlements and system audit',
  TEACHER: 'Own courses, Course Creator delegation, content review and own learners',
  COURSE_CREATOR: 'Delegated course content and, with an entitlement, own independent courses',
  LEARNER: 'Own assigned courses, progress, attempts and certificates',
  REVIEWER: 'Legacy (Sprint 1): read-only monitoring, reports and audit. Not assignable.',
};

/** Role given to a newly provisioned institutional user. Elevated roles are granted explicitly. */
export const DEFAULT_ROLE: RoleName = 'LEARNER';

/** Roles that may hold a course creation / publishing entitlement. */
export const ENTITLEMENT_ELIGIBLE_ROLES: readonly RoleName[] = ['TEACHER', 'COURSE_CREATOR'];

/** Assignable role (accepted by the role-change API and the grant-role tool). */
export function isRoleName(value: string): value is RoleName {
  return (ROLE_NAMES as readonly string[]).includes(value);
}

export function isLegacyRoleName(value: string): value is LegacyRoleName {
  return (LEGACY_ROLE_NAMES as readonly string[]).includes(value);
}

export function isStoredRoleName(value: string): value is StoredRoleName {
  return isRoleName(value) || isLegacyRoleName(value);
}
