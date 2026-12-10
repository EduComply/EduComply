import { useAuth } from '@/auth/authContext';
import { AppShell } from '@/components/layout/AppShell';
import { adminNav, adminPageTitles } from '@/navigation';

/**
 * Admin portal shell (Figma "EduComply — Admin Portal" 343:3): staff sidebar with the
 * navigation filtered to the signed-in role. Rendered inside <RequireAuth portal="admin">.
 */
export function AdminLayout() {
  const { state } = useAuth();
  const roles = state.status === 'authenticated' ? state.user.roles : [];
  const nav = adminNav.filter((item) => item.roles.some((r) => roles.includes(r)));
  const roleLabel = roles.includes('ADMIN') ? 'Admin' : 'Reviewer (legacy)';
  return (
    <AppShell
      basePath="/admin"
      portalLabel="Admin portal"
      nav={nav}
      pageTitles={adminPageTitles}
      variant="staff"
      roleLabel={roleLabel}
      searchPath={roles.includes('ADMIN') ? '/admin/users' : null}
    />
  );
}
