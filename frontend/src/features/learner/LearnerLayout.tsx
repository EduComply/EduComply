import { Link } from 'react-router-dom';
import { useAuth } from '@/auth/authContext';
import { AppShell } from '@/components/layout/AppShell';
import { errorMessage, useResource } from '@/features/admin/useResource';
import { formatDate } from '@/lib/format';
import { learnerNav, learnerPageTitles } from '@/navigation';
import { getNotifications } from './learnerApi';

/** Figma 242:5 sidebar user card: "Learner · Academic Staff". */
function learnerSubtitle(department: string | null, userType: string): string {
  const group =
    department ??
    (userType ? userType.charAt(0) + userType.slice(1).toLowerCase().replace(/_/g, ' ') : '');
  return group ? `Learner · ${group}` : 'Learner';
}

/** Real notifications (SCRUM-20 GET /me/notifications), loaded when the panel opens. */
function NotificationsPanel() {
  const list = useResource('learner-notifications', (signal) => getNotifications(signal));
  if (list.status === 'loading') return <p className="muted">Loading notifications…</p>;
  if (list.status === 'error') return <p className="muted">{errorMessage(list.error)}</p>;
  if (list.data.data.length === 0) {
    return (
      <>
        <p>
          <strong>No notifications.</strong>
        </p>
        <p className="muted">You will be notified here when a course is assigned to you.</p>
      </>
    );
  }
  return (
    <ul className="notification-list">
      {list.data.data.map((n) => (
        <li key={n.id} className={n.readAt ? '' : 'unread'}>
          <p className="notification-title">{n.title}</p>
          <p className="muted">{n.body}</p>
          <p className="notification-meta">
            {formatDate(n.createdAt)}
            {n.courseId && (
              <>
                {' · '}
                <Link to={`/learner/courses/${n.courseId}`}>Open course</Link>
              </>
            )}
          </p>
        </li>
      ))}
    </ul>
  );
}

/** Learner portal frame: the white Figma sidebar with icon rail, user card and Log out. */
export function LearnerLayout() {
  const { state } = useAuth();
  const user = state.status === 'authenticated' ? state.user : null;
  return (
    <AppShell
      basePath="/learner"
      portalLabel="Learner portal"
      nav={learnerNav}
      pageTitles={learnerPageTitles}
      variant="staff"
      roleLabel="Learner"
      showRoleChip={false}
      userSubtitle={user ? learnerSubtitle(user.department, user.userType) : 'Learner'}
      searchPath="/learner/courses"
      collapsible
      notificationsPanel={<NotificationsPanel />}
    />
  );
}
