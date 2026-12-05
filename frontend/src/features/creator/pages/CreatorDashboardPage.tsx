import { Link } from 'react-router-dom';
import { Card, ErrorState, LoadingState, StatTile } from '@/components/ui';
import { getMyPermissions } from '@/features/access/accessApi';
import { EntitlementSummary } from '@/features/access/components';
import { FutureFeature } from '@/features/admin/components';
import { errorMessage, useResource } from '@/features/admin/useResource';
import { PortalWelcome, ShortcutGrid } from '@/features/shared/PortalDashboard';

/**
 * Course Creator dashboard (Figma 357:40). Shows the two independent access mechanisms side by
 * side: Teacher-delegated courses and Admin-authorized independent access.
 */
export function CreatorDashboardPage() {
  const perms = useResource('my-permissions', (signal) => getMyPermissions(signal));
  return (
    <>
      <PortalWelcome
        greeting="Welcome back"
        description="Build learning experiences for the courses and modules you have been given access to."
        actions={
          <Link className="btn btn-primary" to="/creator/assigned">
            View assigned courses
          </Link>
        }
      />
      {perms.status === 'loading' && <LoadingState label="Loading your access…" />}
      {perms.status === 'error' && (
        <ErrorState title="Your access could not be loaded" message={errorMessage(perms.error)} />
      )}
      {perms.status === 'ok' && (
        <>
          <div className="stat-grid">
            <StatTile
              label="Assigned courses"
              value={perms.data.delegatedCourseCount}
              hint="Delegated by Teachers"
              icon="book"
              tone="info"
            />
            <StatTile
              label="My own courses"
              value={perms.data.ownedCourseCount}
              hint="Independent access"
              icon="clipboard"
              tone="info"
            />
          </div>
          <div className="grid-2 admin-dashboard-grid">
            <Card title="Teacher-delegated access">
              <p className="muted">
                {perms.data.delegatedCourseCount > 0
                  ? `You can work on ${perms.data.delegatedCourseCount} course${perms.data.delegatedCourseCount === 1 ? '' : 's'} owned by Teachers, within the modules and actions they granted. Your work is submitted for Teacher review.`
                  : 'No Teacher has given you access to a course yet.'}
              </p>
              <Link to="/creator/assigned">My assigned courses</Link>
            </Card>
            <Card title="Independent access">
              <EntitlementSummary
                permissions={perms.data}
                independentLabel="As an Independent Course Creator you can"
              />
              <Link to="/creator/courses">My own courses</Link>
            </Card>
          </div>
          <ShortcutGrid
            items={[
              {
                to: '/creator/assigned',
                title: 'Assigned courses',
                text: 'Delegated by Teachers.',
              },
              { to: '/creator/courses', title: 'My own courses', text: 'Independent courses.' },
              { to: '/creator/profile', title: 'My profile', text: 'Your institutional account.' },
            ]}
          />
        </>
      )}
      <FutureFeature sprint={3}>
        Content workspace, video and quiz editor and submissions arrive with course content
        management.
      </FutureFeature>
    </>
  );
}
