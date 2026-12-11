/**
 * Central authorization policies (Architecture V2.1 "Authorization Policies"):
 *   1. load the minimum ownership / scope metadata,
 *   2. authorize(actor, action, resource),
 *   3. only then disclose or modify.
 *
 * Deny by default. Combines role-based access, resource ownership, scoped delegated
 * permissions, effective access entitlements and account status. Pure functions: no Express,
 * Prisma or Redis, so every rule is unit-tested without a database.
 *
 * Error convention: 404 when the resource is outside the actor's scope (existence is not
 * disclosed), 403 when the actor is in scope but the action is not permitted.
 */
import type { StoredRoleName } from '../../users/domain/roles.js';
import type { EffectiveEntitlement } from './entitlements.js';

// ── Actions ────────────────────────────────────────────────────────────────────────────────

/** System-level actions (no course resource). */
export const SYSTEM_ACTIONS = [
  'user.manage',
  'role.manage',
  'account.manage',
  'entitlement.manage',
  'audit.view',
  'payment.manage',
  'payment.verify',
  'report.compliance',
  'monitoring.review',
  'certificate.manage',
  'course.create',
  'course.list_owned',
  'delegation.directory',
  'delegation.list_received',
  // Sprint 2 (SCRUM-57): a Course Creator's own submissions and the Teacher's feedback.
  'submission.list_own',
  // Sprint 2 (SCRUM-20): learner assignment and notifications.
  'learner.directory',
  'enrolment.list_own',
  'notification.list_own',
] as const;
export type SystemAction = (typeof SYSTEM_ACTIONS)[number];

/** Actions on one course (and optionally one of its modules). */
export const COURSE_ACTIONS = [
  'course.view',
  'course.update',
  'course.archive',
  'course.publish',
  'version.create',
  'module.create',
  'module.view',
  'content.edit_videos',
  'content.edit_quizzes',
  'content.submit',
  'content.review',
  'delegation.view',
  'delegation.manage',
  'delegation.revoke',
  'learner.assign',
  'learner.progress.view',
  // Sprint 2 (SCRUM-18): read the course's question banks, answer keys included. Changes use
  // 'content.edit_quizzes' without a module (course-level), see authorizeDelegate.
  'question_bank.view',
] as const;
export type CourseAction = (typeof COURSE_ACTIONS)[number];

export type Action = SystemAction | CourseAction;

// ── Inputs ─────────────────────────────────────────────────────────────────────────────────

export interface Actor {
  id: string;
  role: StoredRoleName;
  isActive: boolean;
  /** Evaluated at server time from PostgreSQL (see evaluateEntitlement). */
  entitlement: EffectiveEntitlement;
}

export type CourseStatus = 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';

/** Minimum course metadata needed to authorize (loaded before any full data). */
export interface CourseScope {
  id: string;
  ownerId: string;
  /** The owner's role right now (loaded from PostgreSQL); null if the owner row is missing. */
  ownerRole: StoredRoleName | null;
  status: CourseStatus;
}

export type ScopeType = 'ENTIRE_COURSE' | 'SELECTED_MODULES';

/** The actor's own ACTIVE delegated grant on the course, if any. */
export interface DelegationScope {
  id: string;
  courseId: string;
  creatorId: string;
  scopeType: ScopeType;
  /** Version a SELECTED_MODULES scope is pinned to (null for ENTIRE_COURSE). */
  courseVersionId: string | null;
  moduleIds: readonly string[];
  canView: boolean;
  canEditVideos: boolean;
  canEditQuizzes: boolean;
  canSubmit: boolean;
  revokedAt: Date | null;
}

export interface ModuleRef {
  id: string;
  courseVersionId: string;
}

export interface CourseResource {
  course: CourseScope;
  /** The actor's delegated grant on this course (only its own; never another creator's). */
  delegation?: DelegationScope | null;
  /** Required for module-level actions. */
  module?: ModuleRef;
}

// ── Decisions ──────────────────────────────────────────────────────────────────────────────

export type DenyReason =
  | 'ACCOUNT_INACTIVE'
  | 'ROLE_NOT_ALLOWED'
  | 'ENTITLEMENT_REQUIRED'
  | 'PUBLISH_ENTITLEMENT_REQUIRED'
  | 'OUT_OF_SCOPE'
  | 'NOT_OWNER'
  | 'DELEGATE_NOT_PERMITTED'
  | 'INDEPENDENT_CREATOR_CANNOT_DELEGATE'
  | 'COURSE_ARCHIVED'
  | 'COURSE_NOT_PUBLISHED'
  | 'MODULE_REQUIRED';

export type Decision =
  | { allowed: true; relation?: 'OWNER' | 'DELEGATED' }
  | { allowed: false; status: 403 | 404; reason: DenyReason };

const allow = (relation?: 'OWNER' | 'DELEGATED'): Decision =>
  relation ? { allowed: true, relation } : { allowed: true };
const forbid = (reason: DenyReason): Decision => ({ allowed: false, status: 403, reason });
const hidden = (reason: DenyReason = 'OUT_OF_SCOPE'): Decision => ({
  allowed: false,
  status: 404,
  reason,
});

// ── System-level policy ────────────────────────────────────────────────────────────────────

const AUTHORING_ROLES: readonly StoredRoleName[] = ['TEACHER', 'COURSE_CREATOR'];

/**
 * Which roles may perform each system-level action. ADMIN manages users, roles, accounts,
 * entitlements and (later) payments, compliance, monitoring and certificates — but does NOT
 * receive course authoring. The legacy REVIEWER keeps its Sprint 1 read-only rights.
 */
const SYSTEM_ROLES: Record<SystemAction, readonly StoredRoleName[]> = {
  'user.manage': ['ADMIN'],
  'role.manage': ['ADMIN'],
  'account.manage': ['ADMIN'],
  'entitlement.manage': ['ADMIN'],
  'audit.view': ['ADMIN', 'REVIEWER'],
  'payment.manage': ['ADMIN'],
  'payment.verify': ['ADMIN'],
  'report.compliance': ['ADMIN', 'REVIEWER'],
  'monitoring.review': ['ADMIN', 'REVIEWER'],
  'certificate.manage': ['ADMIN'],
  'course.create': AUTHORING_ROLES,
  'course.list_owned': AUTHORING_ROLES,
  'delegation.directory': ['TEACHER'],
  'delegation.list_received': ['COURSE_CREATOR'],
  'submission.list_own': ['COURSE_CREATOR'],
  // Course owners pick learners to assign (needs an entitlement, like learner.assign).
  'learner.directory': AUTHORING_ROLES,
  // A learner's own assigned courses ("My Courses"); no acceptance step.
  'enrolment.list_own': ['LEARNER'],
  // Every account reads and marks its own notifications.
  'notification.list_own': ['ADMIN', 'TEACHER', 'COURSE_CREATOR', 'LEARNER', 'REVIEWER'],
};

export function authorizeSystem(actor: Actor, action: SystemAction): Decision {
  if (!actor.isActive) return forbid('ACCOUNT_INACTIVE');
  if (!SYSTEM_ROLES[action].includes(actor.role)) return forbid('ROLE_NOT_ALLOWED');
  if (action === 'course.create' && !actor.entitlement.canCreateCourse) {
    return forbid('ENTITLEMENT_REQUIRED');
  }
  if (action === 'delegation.directory' && !actor.entitlement.canCreateCourse) {
    return forbid('ENTITLEMENT_REQUIRED');
  }
  if (action === 'learner.directory' && !actor.entitlement.canCreateCourse) {
    return forbid('ENTITLEMENT_REQUIRED');
  }
  return allow();
}

/** System-level capabilities the actor holds right now (for GET /me/permissions). */
export function systemCapabilities(actor: Actor): SystemAction[] {
  return SYSTEM_ACTIONS.filter((a) => authorizeSystem(actor, a).allowed);
}

// ── Course-level policy ────────────────────────────────────────────────────────────────────

/** A delegated grant counts only if it is active, held by an active COURSE_CREATOR, for this
 * course, the course is not archived, and the course owner still holds the TEACHER role (only
 * Teachers delegate; a grant must never outlive the grantor's role, even if a concurrent role
 * change missed revoking it). Revocation therefore applies on the next request. */
export function isDelegationEffective(
  actor: Actor,
  course: CourseScope,
  delegation: DelegationScope | null | undefined,
): delegation is DelegationScope {
  return (
    !!delegation &&
    delegation.revokedAt === null &&
    delegation.creatorId === actor.id &&
    delegation.courseId === course.id &&
    actor.role === 'COURSE_CREATOR' &&
    actor.isActive &&
    course.ownerRole === 'TEACHER' &&
    course.status !== 'ARCHIVED'
  );
}

/** Is the module inside the delegated scope? ENTIRE_COURSE: every module of every version.
 * SELECTED_MODULES: only the listed modules of the pinned version (never new modules or new
 * versions). */
export function moduleInScope(delegation: DelegationScope, module: ModuleRef): boolean {
  if (delegation.scopeType === 'ENTIRE_COURSE') return true;
  return (
    delegation.courseVersionId === module.courseVersionId &&
    delegation.moduleIds.includes(module.id)
  );
}

const DELEGATE_FLAG: Partial<Record<CourseAction, keyof DelegationScope>> = {
  'content.edit_videos': 'canEditVideos',
  'content.edit_quizzes': 'canEditQuizzes',
  'content.submit': 'canSubmit',
};

/** Actions an owner may perform only with an entitlement that allows course creation. */
const OWNER_NEEDS_CREATE = new Set<CourseAction>([
  'course.update',
  'course.archive',
  'version.create',
  'module.create',
  'content.edit_videos',
  'content.edit_quizzes',
  'content.submit',
  'delegation.manage',
  'learner.assign',
]);

/** Actions that change a course and are therefore impossible once it is archived. */
const MUTATING = new Set<CourseAction>([
  'course.update',
  'course.archive',
  'course.publish',
  'version.create',
  'module.create',
  'content.edit_videos',
  'content.edit_quizzes',
  'content.submit',
  'content.review',
  'delegation.manage',
  'learner.assign',
]);

export function authorizeCourse(
  actor: Actor,
  action: CourseAction,
  resource: CourseResource,
): Decision {
  if (!actor.isActive) return forbid('ACCOUNT_INACTIVE');
  const { course } = resource;
  const isOwner = course.ownerId === actor.id && AUTHORING_ROLES.includes(actor.role);
  const delegation = isDelegationEffective(actor, course, resource.delegation)
    ? resource.delegation
    : null;

  // Step 1 — scope: neither owner nor effective delegate → the course does not exist for them.
  // This includes ADMIN: Admins do not author or browse courses through these endpoints.
  if (!isOwner && !delegation) return hidden();

  if (isOwner) return authorizeOwner(actor, action, course);
  return authorizeDelegate(action, resource, delegation!);
}

function authorizeOwner(actor: Actor, action: CourseAction, course: CourseScope): Decision {
  const ent = actor.entitlement;
  if (course.status === 'ARCHIVED' && MUTATING.has(action)) return forbid('COURSE_ARCHIVED');

  switch (action) {
    case 'course.view':
    case 'module.view':
    case 'learner.progress.view':
    case 'question_bank.view':
      return allow('OWNER');
    case 'delegation.view':
    case 'delegation.revoke':
      // Revoking must always be possible, even without an effective entitlement.
      return actor.role === 'TEACHER'
        ? allow('OWNER')
        : forbid('INDEPENDENT_CREATOR_CANNOT_DELEGATE');
    case 'delegation.manage':
      if (actor.role !== 'TEACHER') return forbid('INDEPENDENT_CREATOR_CANNOT_DELEGATE');
      return ent.canCreateCourse ? allow('OWNER') : forbid('ENTITLEMENT_REQUIRED');
    case 'content.review':
      // Teachers review delegated content; Independent Creators need no review of their own.
      return actor.role === 'TEACHER' ? allow('OWNER') : forbid('ROLE_NOT_ALLOWED');
    case 'course.publish':
      return ent.canPublishCourse ? allow('OWNER') : forbid('PUBLISH_ENTITLEMENT_REQUIRED');
    case 'learner.assign':
      if (!ent.canCreateCourse) return forbid('ENTITLEMENT_REQUIRED');
      return course.status === 'PUBLISHED' ? allow('OWNER') : forbid('COURSE_NOT_PUBLISHED');
    default:
      if (OWNER_NEEDS_CREATE.has(action)) {
        return ent.canCreateCourse ? allow('OWNER') : forbid('ENTITLEMENT_REQUIRED');
      }
      return forbid('ROLE_NOT_ALLOWED');
  }
}

function authorizeDelegate(
  action: CourseAction,
  resource: CourseResource,
  delegation: DelegationScope,
): Decision {
  switch (action) {
    case 'course.view':
      return delegation.canView ? allow('DELEGATED') : forbid('DELEGATE_NOT_PERMITTED');
    case 'question_bank.view':
      return courseLevelQuizAccess(delegation);
    case 'module.view':
    case 'content.edit_videos':
    case 'content.edit_quizzes':
    case 'content.submit': {
      // Question banks belong to the whole course (SCRUM-18): without a module, quiz editing
      // is course-level and needs an ENTIRE_COURSE grant. A SELECTED_MODULES grant never
      // widens into course-level rights.
      if (!resource.module && action === 'content.edit_quizzes') {
        return courseLevelQuizAccess(delegation);
      }
      if (!resource.module) return forbid('MODULE_REQUIRED');
      // Outside the delegated modules the module "does not exist" for this creator.
      if (!moduleInScope(delegation, resource.module)) return hidden();
      if (action === 'module.view') {
        return delegation.canView ? allow('DELEGATED') : forbid('DELEGATE_NOT_PERMITTED');
      }
      const flag = DELEGATE_FLAG[action]!;
      return delegation[flag] === true ? allow('DELEGATED') : forbid('DELEGATE_NOT_PERMITTED');
    }
    // Delegates never publish, archive, restructure, delegate, review, assign learners or see
    // learner data of Teacher-owned courses.
    default:
      return forbid('DELEGATE_NOT_PERMITTED');
  }
}

/** Course-level quiz content (question banks): ENTIRE_COURSE grants with "edit quizzes" only. */
function courseLevelQuizAccess(delegation: DelegationScope): Decision {
  if (delegation.scopeType !== 'ENTIRE_COURSE') return forbid('DELEGATE_NOT_PERMITTED');
  return delegation.canEditQuizzes ? allow('DELEGATED') : forbid('DELEGATE_NOT_PERMITTED');
}

/** Convenience: which course actions does the actor hold on this resource? */
export function courseCapabilities(actor: Actor, resource: CourseResource): CourseAction[] {
  return COURSE_ACTIONS.filter((a) => authorizeCourse(actor, a, resource).allowed);
}
