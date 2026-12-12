import type { Role } from '@/auth/session';
import type { IconName } from '@/components/icons';

export interface NavItem {
  /** Path relative to the portal root, e.g. "training" → /learner/training */
  path: string;
  label: string;
  /** Sprint / phase in which the screen's data becomes real (backend APIs). */
  sprint: number;
  /** Sidebar icon (staff portals, as in Figma). */
  icon?: IconName;
}

/**
 * Learner navigation — order, labels and icons from the Figma "Learner Portal Interactive
 * Prototype" sidebar (242:5, frame 311:119).
 */
export const learnerNav: NavItem[] = [
  { path: 'dashboard', label: 'Dashboard', sprint: 2, icon: 'grid' },
  { path: 'courses', label: 'My Courses', sprint: 2, icon: 'bookOpen' },
  { path: 'assessments', label: 'Assessments', sprint: 4, icon: 'clipboard' },
  { path: 'progress', label: 'My Progress', sprint: 4, icon: 'trending' },
  { path: 'achievements', label: 'My Achievements', sprint: 5, icon: 'trophy' },
  { path: 'certificates', label: 'My Certificates', sprint: 5, icon: 'award' },
  { path: 'calendar', label: 'Calendar', sprint: 6, icon: 'calendar' },
  { path: 'profile', label: 'Profile', sprint: 1, icon: 'user' },
  { path: 'settings', label: 'Settings', sprint: 6, icon: 'sliders' },
];

/**
 * Top-bar titles for nested learner pages (Figma frame titles). The sidebar keeps the
 * parent section active, e.g. Course Details highlights "My Courses".
 */
export const learnerPageTitles: Array<{ pattern: RegExp; title: string }> = [
  { pattern: /^\/learner\/courses\/[^/]+$/, title: 'Course Details' },
  { pattern: /^\/learner\/training\/[^/]+$/, title: 'Video Learning' },
  { pattern: /^\/learner\/assessments\/[^/]+\/result$/, title: 'Assessment Results' },
  { pattern: /^\/learner\/assessments\/[^/]+$/, title: 'Interactive Assessment' },
];

/** Admin navigation item; `roles` limits who sees it (the API enforces the same rules). */
export interface AdminNavItem extends NavItem {
  roles: Array<Extract<Role, 'ADMIN' | 'REVIEWER'>>;
}

/**
 * Admin portal — Figma "EduComply — Admin Portal" (343:3): Dashboard, User Management,
 * Role Management / Access Control, Activity Logs, Profile. ADMIN manages users, roles,
 * account status and access entitlements; it does not author courses. The legacy REVIEWER
 * role keeps its Sprint 1 read-only pages until the client decides on those accounts.
 */
export const adminNav: AdminNavItem[] = [
  { path: 'dashboard', label: 'Dashboard', sprint: 1, roles: ['ADMIN', 'REVIEWER'] },
  { path: 'users', label: 'User Management', sprint: 1, roles: ['ADMIN'] },
  { path: 'entitlements', label: 'Access Entitlements', sprint: 2, roles: ['ADMIN'] },
  { path: 'access-control', label: 'Access Control', sprint: 2, roles: ['ADMIN'] },
  { path: 'learners', label: 'Learner Management', sprint: 1, roles: ['ADMIN'] },
  { path: 'monitoring', label: 'Monitoring', sprint: 5, roles: ['ADMIN', 'REVIEWER'] },
  { path: 'certificates', label: 'Certificates', sprint: 5, roles: ['ADMIN'] },
  { path: 'payments', label: 'Payments', sprint: 7, roles: ['ADMIN'] },
  { path: 'reports', label: 'Reports', sprint: 6, roles: ['ADMIN', 'REVIEWER'] },
  { path: 'audit', label: 'Activity Logs', sprint: 1, roles: ['ADMIN', 'REVIEWER'] },
  { path: 'profile', label: 'Profile', sprint: 1, roles: ['ADMIN', 'REVIEWER'] },
];

export const adminPageTitles: Array<{ pattern: RegExp; title: string }> = [
  { pattern: /^\/admin\/users\/[^/]+$/, title: 'User details' },
  { pattern: /^\/admin\/profile$/, title: 'Administrator profile' },
  { pattern: /^\/admin\/access-control$/, title: 'Access Control' },
];

/** Teacher portal — Figma "EduComply — Teacher Portal" (314:2) sidebar order. */
export const teacherNav: NavItem[] = [
  { path: 'dashboard', label: 'Dashboard', sprint: 1, icon: 'grid' },
  { path: 'courses', label: 'My Courses', sprint: 2, icon: 'bookOpen' },
  { path: 'creators', label: 'Course Creators', sprint: 2, icon: 'userPlus' },
  { path: 'assignments', label: 'Learner Assignments', sprint: 3, icon: 'calendarCheck' },
  { path: 'progress', label: 'Learner Progress', sprint: 4, icon: 'trending' },
  { path: 'assessments', label: 'Assessments & Results', sprint: 4, icon: 'barChart' },
  { path: 'profile', label: 'My Profile', sprint: 1, icon: 'user' },
];

export const teacherPageTitles: Array<{ pattern: RegExp; title: string }> = [
  { pattern: /^\/teacher\/courses\/[^/]+\/lessons\/[^/]+\/quizzes$/, title: 'Video & Quiz Editor' },
  {
    pattern: /^\/teacher\/courses\/[^/]+\/lessons\/[^/]+\/checkpoints$/,
    title: 'Video checkpoints',
  },
  { pattern: /^\/teacher\/courses\/new$/, title: 'Create new course' },
  { pattern: /^\/teacher\/courses\/[^/]+\/setup\/\d$/, title: 'Create course' },
  { pattern: /^\/teacher\/courses\/[^/]+$/, title: 'Course details' },
];

/** Course Creator portal — Figma "EduComply — Course Creator Portal" (355:3) sidebar order. */
export const creatorNav: NavItem[] = [
  { path: 'dashboard', label: 'Dashboard', sprint: 1, icon: 'grid' },
  { path: 'assigned', label: 'My Assigned Courses', sprint: 2, icon: 'bookOpen' },
  { path: 'courses', label: 'My Own Courses', sprint: 2, icon: 'folderPlus' },
  { path: 'submissions', label: 'My Submissions', sprint: 3, icon: 'send' },
  { path: 'profile', label: 'My Profile', sprint: 1, icon: 'user' },
];

export const creatorPageTitles: Array<{ pattern: RegExp; title: string }> = [
  { pattern: /^\/creator\/assigned\/[^/]+$/, title: 'Assigned course' },
  { pattern: /^\/creator\/courses\/[^/]+\/lessons\/[^/]+\/quizzes$/, title: 'Video & Quiz Editor' },
  {
    pattern: /^\/creator\/courses\/[^/]+\/lessons\/[^/]+\/checkpoints$/,
    title: 'Video checkpoints',
  },
  { pattern: /^\/creator\/courses\/new$/, title: 'Create new course' },
  { pattern: /^\/creator\/courses\/[^/]+\/setup\/\d$/, title: 'Create course' },
  { pattern: /^\/creator\/courses\/[^/]+$/, title: 'Course details' },
];
