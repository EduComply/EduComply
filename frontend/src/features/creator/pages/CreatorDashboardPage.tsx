import { FutureFeature } from '@/features/admin/components';
import { PortalWelcome, ShortcutGrid } from '@/features/shared/PortalDashboard';

/** Course Creator dashboard foundation (Figma 357:40). Assigned content arrives with Phase 2. */
export function CreatorDashboardPage() {
  return (
    <>
      <PortalWelcome
        greeting="Welcome back"
        description="Build learning experiences for the courses and modules you have been given access to."
      />
      <FutureFeature sprint={2}>
        Assigned courses, module access and independent course creation are being added.
      </FutureFeature>
      <ShortcutGrid
        items={[{ to: '/creator/profile', title: 'My profile', text: 'Your institutional account.' }]}
      />
    </>
  );
}
