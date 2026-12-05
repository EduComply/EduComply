import { AppShell } from '@/components/layout/AppShell';
import { creatorNav, creatorPageTitles } from '@/navigation';

/** Course Creator portal shell (Figma "EduComply — Course Creator Portal" 355:3). */
export function CreatorLayout() {
  return (
    <AppShell
      basePath="/creator"
      portalLabel="Course Creator portal"
      nav={creatorNav}
      pageTitles={creatorPageTitles}
      variant="staff"
      roleLabel="Course Creator"
      searchPath="/creator/assigned"
    />
  );
}
