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
  CourseVersionPublished: 'course_version.published',
  ModuleCreated: 'module.created',
  // Sprint 2 — SCRUM-17 video lessons
  VideoCreated: 'video.created',
  VideoUpdated: 'video.updated',
  VideoDeleted: 'video.deleted',
  VideosReordered: 'video.reordered',
  // Sprint 2 — content authoring
  AssessmentConfigUpdated: 'assessment_config.updated',
  // Sprint 2 — SCRUM-61 sensitive video segments
  SegmentCreated: 'video_segment.created',
  SegmentUpdated: 'video_segment.updated',
  SegmentDeleted: 'video_segment.deleted',
  SegmentSubmitted: 'video_segment.submitted',
  SegmentApproved: 'video_segment.approved',
  SegmentRejected: 'video_segment.rejected',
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
  // Sprint 2 — question banks (SCRUM-18)
  QuestionBankCreated: 'question_bank.created',
  QuestionBankUpdated: 'question_bank.updated',
  QuestionBankArchived: 'question_bank.archived',
  QuestionCreated: 'question.created',
  QuestionRevised: 'question.revised',
  QuestionRetired: 'question.retired',
  // Sprint 2 — SCRUM-59 pre-video and post-video quizzes
  LessonQuizUpdated: 'lesson_quiz.updated',
  // Sprint 2 — SCRUM-60 checkpoint questions at video timestamps
  CheckpointCreated: 'checkpoint.created',
  CheckpointUpdated: 'checkpoint.updated',
  CheckpointDeleted: 'checkpoint.deleted',
  // Sprint 2 — learner assignment and notifications (SCRUM-20)
  EnrolmentCreated: 'enrolment.created',
  NotificationRead: 'notification.read',
  // Operations
  DeploymentEnvironmentChanged: 'system.deployment_environment_changed',
} as const;

export type AuditActionName = (typeof AuditAction)[keyof typeof AuditAction];
