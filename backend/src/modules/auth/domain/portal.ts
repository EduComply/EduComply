/**
 * Which portal a signed-in user may open and where they land after sign-in. Decided on the
 * server from the user's role in the database (never from the IdP, email or the browser);
 * the frontend only renders what GET /me reports, and every API enforces its own policy.
 *
 *   ADMIN          → /admin/dashboard
 *   TEACHER        → /teacher/dashboard
 *   COURSE_CREATOR → /creator/dashboard
 *   LEARNER        → /learner/dashboard
 *   REVIEWER (legacy, Sprint 1) → /admin/dashboard (read-only pages only)
 *
 * One role per user (ER), so the priority list only matters for the `roles` array shape.
 */
export type Portal = 'admin' | 'teacher' | 'creator' | 'learner';

export const PORTALS: readonly Portal[] = ['admin', 'teacher', 'creator', 'learner'];

/** Roles that may open each portal (pages inside a portal may restrict further). */
const PORTAL_ROLES: Record<Portal, readonly string[]> = {
  admin: ['ADMIN', 'REVIEWER'],
  teacher: ['TEACHER'],
  creator: ['COURSE_CREATOR'],
  learner: ['LEARNER'],
};

const PORTAL_HOME: Record<Portal, string> = {
  admin: '/admin/dashboard',
  teacher: '/teacher/dashboard',
  creator: '/creator/dashboard',
  learner: '/learner/dashboard',
};

/** Highest-priority role first. */
const LANDING_PRIORITY: ReadonlyArray<{ role: string; portal: Portal }> = [
  { role: 'ADMIN', portal: 'admin' },
  { role: 'TEACHER', portal: 'teacher' },
  { role: 'COURSE_CREATOR', portal: 'creator' },
  { role: 'REVIEWER', portal: 'admin' },
  { role: 'LEARNER', portal: 'learner' },
];

export function portalsFor(roles: readonly string[]): Portal[] {
  return PORTALS.filter((p) => PORTAL_ROLES[p].some((r) => roles.includes(r)));
}

/** Default page after sign-in; "/" (the public landing page) for a user without any role. */
export function homePathFor(roles: readonly string[]): string {
  const match = LANDING_PRIORITY.find((entry) => roles.includes(entry.role));
  return match ? PORTAL_HOME[match.portal] : '/';
}

/** Portal a (sanitised, same-origin) path belongs to, or null for public pages. */
export function portalOfPath(path: string): Portal | null {
  const pathname = path.split(/[?#]/, 1)[0] ?? '';
  for (const portal of PORTALS) {
    if (pathname === `/${portal}` || pathname.startsWith(`/${portal}/`)) return portal;
  }
  return null;
}

/**
 * Where to send the browser after a successful callback. A deep link (e.g. a page the user
 * tried to open before signing in) is kept when the user may open that portal; the public
 * landing page or a portal the user may not use is replaced by the user's home page.
 */
export function postLoginPath(returnTo: string, roles: readonly string[]): string {
  const portal = portalOfPath(returnTo);
  if (portal && portalsFor(roles).includes(portal)) return returnTo;
  return homePathFor(roles);
}
