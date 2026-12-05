import { FutureFeature } from '@/features/admin/components';
import { PortalWelcome, ShortcutGrid } from '@/features/shared/PortalDashboard';

/** Teacher dashboard foundation (Figma 318:57). Course data arrives with Phase 2. */
export function TeacherDashboardPage() {
  return (
    <>
      <PortalWelcome
        greeting="Welcome back"
        description="Manage your training programmes, empower Course Creators and track learner success."
      />
      <FutureFeature sprint={2}>
        Course ownership, Course Creator delegation and access entitlements are being added.
      </FutureFeature>
      <ShortcutGrid
        items={[{ to: '/teacher/profile', title: 'My profile', text: 'Your institutional account.' }]}
      />
    </>
  );
}
