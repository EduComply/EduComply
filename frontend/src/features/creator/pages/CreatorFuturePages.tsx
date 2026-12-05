import { FuturePage } from '@/features/shared/PortalDashboard';

/** Figma 359:967 — content submitted for Teacher review. */
export function MySubmissionsPage() {
  return (
    <FuturePage
      title="My submissions"
      description="Lessons you submitted for Teacher review, with feedback and status."
      sprint={3}
    >
      Submission and review need video lessons and content revisions. The permission rule is in
      place: you can submit only content inside a course or module a Teacher delegated to you with
      “Submit for review”. Content in your own independent courses needs no Teacher approval.
    </FuturePage>
  );
}
