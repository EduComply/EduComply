import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '@/auth/authContext';
import { Icon } from '@/components/icons';
import { config } from '@/config';
import { initials } from '@/lib/format';
import type { NavItem } from '@/navigation';
import bellIcon from '@/assets/figma/bell-icon.svg';
import logo from '@/assets/figma/educomply-logo.png';
import logoutIcon from '@/assets/figma/logout-icon.svg';

interface AppShellProps {
  /** Portal root, e.g. "/learner" or "/admin". */
  basePath: string;
  portalLabel: string;
  nav: NavItem[];
  /** Top-bar titles for nested pages that are not sidebar items. */
  pageTitles?: Array<{ pattern: RegExp; title: string }>;
  /** Optional label under the logo, e.g. "Administrator" (learner variant only). */
  badge?: string;
  /**
   * "learner" keeps the verified gradient sidebar of the learner Figma frames; "staff" is the
   * white sidebar of the Admin, Teacher and Course Creator Figma portals (role chip, user card).
   */
  variant?: 'learner' | 'staff';
  /** Role chip text under the logo (staff variant), e.g. "Teacher". */
  roleLabel?: string;
  /** Target of the top-bar Search link; hidden when the portal has no search page yet. */
  searchPath?: string | null;
  /** Staff variant: show the role chip under the logo (the learner sidebar has none). */
  showRoleChip?: boolean;
  /** Second line of the sidebar user card; defaults to `roleLabel`. */
  userSubtitle?: string;
  /** Adds the Figma "Collapse sidebar" button (icon rail on wide screens). */
  collapsible?: boolean;
  /** Content of the Notifications popover; defaults to an honest "no notifications" note. */
  notificationsPanel?: ReactNode;
}

const COLLAPSED_KEY = 'ec.sidebarCollapsed';

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Figma "Layout / Sidebar + Header": gradient sidebar (logo, navigation, Log out) and a
 * top bar (page title, Search, Notifications, avatar). Below 960 px the sidebar becomes an
 * off-canvas drawer opened by the menu button.
 */
export function AppShell({
  basePath,
  portalLabel,
  nav,
  pageTitles = [],
  badge,
  variant = 'learner',
  roleLabel,
  searchPath = `${basePath}/training`,
  showRoleChip = true,
  userSubtitle,
  collapsible = false,
  notificationsPanel,
}: AppShellProps) {
  const staff = variant === 'staff';
  const { pathname } = useLocation();
  const { state, signOut } = useAuth();
  // Open state is tied to the path it was opened on, so navigating closes it automatically.
  const [navOpenAt, setNavOpenAt] = useState<string | null>(null);
  const [notificationsOpenAt, setNotificationsOpenAt] = useState<string | null>(null);
  const navOpen = navOpenAt === pathname;
  const notificationsOpen = notificationsOpenAt === pathname;
  const setNavOpen = (open: boolean) => setNavOpenAt(open ? pathname : null);
  const setNotificationsOpen = (open: boolean) => setNotificationsOpenAt(open ? pathname : null);
  const [collapsed, setCollapsed] = useState(() => collapsible && readCollapsed());
  const [signingOut, setSigningOut] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const sidebarId = useId();
  const notificationsId = useId();

  const current = nav.find((item) => pathname.startsWith(`${basePath}/${item.path}`));
  const title =
    pageTitles.find((t) => t.pattern.test(pathname))?.title ?? current?.label ?? portalLabel;
  const user = state.status === 'authenticated' ? state.user : null;

  useEffect(() => {
    document.title = `${title} · ${config.appName}`;
  }, [title]);

  // Escape closes the drawer / popover and returns focus to the menu button.
  useEffect(() => {
    if (!navOpen && !notificationsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (navOpen) menuButton.current?.focus();
      setNavOpenAt(null);
      setNotificationsOpenAt(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const toggleCollapsed = () => {
    const next = !collapsed;
    setCollapsed(next);
    try {
      window.localStorage.setItem(COLLAPSED_KEY, next ? '1' : '0');
    } catch {
      // Storage unavailable (private mode): the choice lasts for this page only.
    }
  };

  const handleSignOut = () => {
    setSigningOut(true);
    setSignOutFailed(false);
    signOut().catch(() => {
      setSigningOut(false);
      setSignOutFailed(true);
    });
  };

  return (
    <div
      className={`shell ${staff ? 'shell-staff' : ''} ${navOpen ? 'nav-open' : ''} ${
        collapsed ? 'sidebar-collapsed' : ''
      }`}
    >
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>

      <aside id={sidebarId} className="sidebar" aria-label={`${portalLabel} navigation`}>
        <Link to={`${basePath}/dashboard`} className="sidebar-logo">
          <img src={logo} alt={config.appName} />
        </Link>
        {!staff && badge && <p className="sidebar-badge">{badge}</p>}
        {collapsible && (
          <button
            type="button"
            className="sidebar-collapse"
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-controls={sidebarId}
            aria-expanded={!collapsed}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            onClick={toggleCollapsed}
          >
            <Icon name={collapsed ? 'chevronsRight' : 'chevronsLeft'} size={18} />
          </button>
        )}
        {staff && showRoleChip && roleLabel && <p className="role-chip">{roleLabel}</p>}
        <button
          type="button"
          className="sidebar-close"
          aria-label="Close menu"
          onClick={() => {
            setNavOpen(false);
            menuButton.current?.focus();
          }}
        >
          <Icon name="close" />
        </button>
        <nav aria-label={portalLabel}>
          <ul className="nav">
            {nav.map((item) => (
              <li key={item.path}>
                <NavLink to={`${basePath}/${item.path}`} title={collapsed ? item.label : undefined}>
                  {item.icon && <Icon name={item.icon} size={18} className="nav-icon" />}
                  <span>{item.label}</span>
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        {staff && user && (
          <div className="sidebar-user">
            <span className="avatar" aria-hidden="true">
              {initials(user.displayName)}
            </span>
            <div>
              <p className="sidebar-user-name">{user.displayName}</p>
              <p className="muted">{userSubtitle ?? roleLabel}</p>
            </div>
          </div>
        )}
        <button
          type="button"
          className="logout-button"
          onClick={handleSignOut}
          disabled={signingOut || !user}
        >
          <span>{signingOut ? 'Logging out…' : 'Log out'}</span>
          {collapsible ? (
            <Icon name="logout" size={20} className="logout-icon" />
          ) : (
            <img src={logoutIcon} alt="" width={26} height={26} />
          )}
        </button>
        {signOutFailed && (
          <p role="alert" className="badge badge-danger" style={{ marginTop: 8 }}>
            Log out failed. Try again.
          </p>
        )}
      </aside>
      <div className="sidebar-backdrop" aria-hidden="true" onClick={() => setNavOpen(false)} />

      <div className="main">
        <header className="topbar">
          <button
            ref={menuButton}
            type="button"
            className="menu-button"
            aria-label="Open menu"
            aria-controls={sidebarId}
            aria-expanded={navOpen}
            onClick={() => setNavOpen(true)}
          >
            <Icon name="menu" size={24} />
          </button>
          <h1>{title}</h1>
          <div className="topbar-actions">
            {searchPath && (
              <Link className="topbar-link" to={searchPath} aria-label="Search training">
                <Icon name="search" size={16} className="label" />
                <span className="label">Search</span>
              </Link>
            )}
            <div className="notifications">
              <button
                type="button"
                className="topbar-link"
                aria-expanded={notificationsOpen}
                aria-controls={notificationsId}
                onClick={() => setNotificationsOpen(!notificationsOpen)}
              >
                <img src={bellIcon} alt="" width={20} height={20} />
                <span className="label">Notifications</span>
              </button>
              {notificationsOpen && (
                <div
                  id={notificationsId}
                  className="popover"
                  role="dialog"
                  aria-label="Notifications"
                >
                  {notificationsPanel ?? (
                    <>
                      <p>
                        <strong>No notifications.</strong>
                      </p>
                      <p className="muted">
                        Assignment and deadline notifications arrive in a later sprint.
                      </p>
                    </>
                  )}
                </div>
              )}
            </div>
            {user && (
              <Link
                to={`${basePath}/profile`}
                className="avatar"
                aria-label={`${user.displayName} (${user.roles.join(', ')}) — view profile`}
                title={`${user.displayName} · ${user.roles.join(', ')}`}
              >
                {initials(user.displayName)}
              </Link>
            )}
          </div>
        </header>
        <main className="content" id="main-content" tabIndex={-1}>
          <Outlet />
        </main>
      </div>
    </div>
  );
}
