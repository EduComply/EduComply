/** Audit action names (dot-separated `<resource>.<event>`). Extend as features are added. */
export const AuditAction = {
  UserCreated: 'user.created',
  UserRoleChanged: 'user.role_changed',
  UserActivated: 'user.activated',
  UserDeactivated: 'user.deactivated',
  IdentityLinked: 'identity.linked',
  AuthLogin: 'auth.login',
  AuthLoginDenied: 'auth.login_denied',
  AuthLogout: 'auth.logout',
  // Phase 2 — ownership, delegation and entitlements (written by modules/access and courses)
  CourseCreated: 'course.created',
  CourseUpdated: 'course.updated',
  CourseArchived: 'course.archived',
  CourseVersionCreated: 'course_version.created',
  ModuleCreated: 'module.created',
  // Sprint 2 — SCRUM-17 video lessons
  VideoCreated: 'video.created',
  VideoUpdated: 'video.updated',
  VideoDeleted: 'video.deleted',
  VideosReordered: 'video.reordered',
  CreatorPermissionGranted: 'creator_permission.granted',
  CreatorPermissionUpdated: 'creator_permission.updated',
  CreatorPermissionRevoked: 'creator_permission.revoked',
  EntitlementGranted: 'entitlement.granted',
  EntitlementActivated: 'entitlement.activated',
  EntitlementRevoked: 'entitlement.revoked',
  EntitlementExpired: 'entitlement.expired',
  AccessDenied: 'authz.denied',
  // Sprint 2 — content submission and Teacher review (SCRUM-57)
  ContentSubmitted: 'content.submitted',
  ContentApproved: 'content.approved',
  ContentApprovedWithoutReview: 'content.approved_without_review',
  ContentChangesRequested: 'content.changes_requested',
  // Operations
  DeploymentEnvironmentChanged: 'system.deployment_environment_changed',
} as const;

export type AuditActionName = (typeof AuditAction)[keyof typeof AuditAction];
