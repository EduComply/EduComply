import { FuturePage } from '@/features/shared/PortalDashboard';

/** Figma 324:237 — assignment of learners to the Teacher's own published courses. */
export function LearnerAssignmentsPage() {
  return (
    <FuturePage
      title="Learner assignments"
      description="Assign your published courses to individual learners or groups."
      sprint={3}
    >
      Assignment needs course publishing and the enrolment module. The authorization rule is
      already in place: only the course owner, with an active entitlement, may assign learners to
      a published course; delegated Course Creators never can.
    </FuturePage>
  );
}

/** Figma 327:310 — progress of learners assigned to the Teacher's own courses. */
export function LearnerProgressPage() {
  return (
    <FuturePage
      title="Learner progress"
      description="Video completion, quiz performance and overall progress for your learners."
      sprint={4}
    >
      Progress becomes available with validated playback and enrolments. You will only see
      learners assigned to courses you own.
    </FuturePage>
  );
}

/** Figma 327:1034 — pre/post-video and final assessment results for the Teacher's learners. */
export function AssessmentResultsPage() {
  return (
    <FuturePage
      title="Assessments & results"
      description="Pre-video, embedded, post-video and final assessment results."
      sprint={4}
    >
      Results arrive with server-side grading. Course Creators never see learner results.
    </FuturePage>
  );
}
