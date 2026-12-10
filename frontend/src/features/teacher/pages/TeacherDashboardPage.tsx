import { Link } from 'react-router-dom';
import { Card, ErrorState, LoadingState, StatTile } from '@/components/ui';
import { getGrantedByMe, getMyPermissions } from '@/features/access/accessApi';
import { EntitlementSummary } from '@/features/access/components';
import { FutureFeature } from '@/features/admin/components';
import { errorMessage, useResource } from '@/features/admin/useResource';
import { PortalWelcome, ShortcutGrid } from '@/features/shared/PortalDashboard';

/**
 * Teacher dashboard (Figma 318:57). Figures come from the API; learner and assessment
 * statistics are clearly marked as future features (no simulated numbers).
 */
export function TeacherDashboardPage() {
  const perms = useResource('my-permissions', (signal) => getMyPermissions(signal));
  const grants = useResource('granted-by-me', (signal) => getGrantedByMe(signal));
  const canCreate = perms.status === 'ok' && perms.data.capabilities.includes('course.create');

  return (
    <>
      <PortalWelcome
        greeting="Welcome back"
        description="Manage your training programmes, empower Course Creators and track learner success."
        actions={
          canCreate ? (
            <Link className="btn btn-primary" to="/teacher/courses">
              Create new course
            </Link>
          ) : undefined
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
              label="Total courses"
              value={perms.data.ownedCourseCount}
              icon="book"
              tone="info"
            />
            <StatTile
              label="Active Course Creators"
              value={
                grants.status === 'ok'
                  ? new Set(grants.data.data.map((g) => g.creator?.id)).size
                  : '—'
              }
              icon="user"
              tone="info"
            />
            <StatTile
              label="Assigned learners"
              value="—"
              hint="Available with learner assignments"
              tone="neutral"
            />
            <StatTile
              label="Pending content reviews"
              value="—"
              hint="Available with content review"
              tone="neutral"
            />
          </div>
          <div className="grid-2 admin-dashboard-grid">
            <Card title="Course creation access">
              <EntitlementSummary permissions={perms.data} independentLabel="You can" />
            </Card>
            <ShortcutGrid
              items={[
                {
                  to: '/teacher/courses',
                  title: 'My courses',
                  text: 'Your own courses and modules.',
                },
                {
                  to: '/teacher/creators',
                  title: 'Course Creators',
                  text: 'Who can work on your courses, and what they may do.',
                },
                {
                  to: '/teacher/profile',
                  title: 'My profile',
                  text: 'Your institutional account.',
                },
              ]}
            />
          </div>
        </>
      )}
      <FutureFeature sprint={3}>
        Learner assignment, learner progress, assessment results and content review arrive with the
        course content and enrolment modules.
      </FutureFeature>
    </>
  );
}
