import { Link, useParams } from 'react-router-dom';
import { Card, EmptyState, ErrorState, LoadingState } from '@/components/ui';
import { Icon } from '@/components/icons';
import {
  getCourse,
  getCourseVersion,
  getMyDelegatedAccess,
  type CreatorPermission,
} from '@/features/access/accessApi';
import { PermissionChips, RestrictedNote, ScopeSummary } from '@/features/access/components';
import { errorMessage, useResource } from '@/features/admin/useResource';
import {
  CourseHeader,
  OwnedCourseDetailPage,
  OwnedCoursesPage,
} from '@/features/shared/OwnedCoursePages';
import { LessonQuizLinks } from '@/features/quizzes/LessonQuizLinks';
import { LessonCheckpointLinks } from '@/features/checkpoints/LessonCheckpointLinks';
import { ApiError } from '@/lib/api';
import { formatDateTime } from '@/lib/format';

/** Figma 357:1069 "My Assigned Courses" — Teacher-delegated access only. */
export function AssignedCoursesPage() {
  const grants = useResource('my-delegated', (signal) => getMyDelegatedAccess(signal));
  return (
    <>
      <div className="page-header">
        <div>
          <h2 className="page-title">My assigned courses</h2>
          <p className="muted page-description">
            Courses Teachers have shared with you. You can work only on the modules and actions they
            granted, and your work goes to the Teacher for review.
          </p>
        </div>
      </div>
      {grants.status === 'loading' && <LoadingState label="Loading assigned courses…" />}
      {grants.status === 'error' && (
        <ErrorState
          title="Assigned courses could not be loaded"
          message={errorMessage(grants.error)}
        />
      )}
      {grants.status === 'ok' &&
        (grants.data.data.length === 0 ? (
          <EmptyState
            icon="book"
            title="No assigned courses"
            message="When a Teacher gives you access to a course, it appears here."
          />
        ) : (
          <div>
            {grants.data.data.map((p: CreatorPermission) => (
              <article key={p.id} className="permission-item">
                <div>
                  <h4>
                    <Link to={`/creator/assigned/${p.courseId}`}>{p.courseTitle}</Link>
                  </h4>
                  <p className="muted">
                    {p.courseCode} · Teacher {p.grantedBy?.displayName} · since{' '}
                    {formatDateTime(p.grantedAt)}
                  </p>
                  <ScopeSummary permission={p} />
                  <PermissionChips permission={p} />
                </div>
                <span className="status-pill status-active">Delegated</span>
              </article>
            ))}
          </div>
        ))}
    </>
  );
}

/** Assigned course: the course and only the modules inside the delegated scope. */
export function AssignedCourseDetailPage() {
  const { courseId = '' } = useParams();
  const course = useResource(`assigned-course|${courseId}`, (signal) =>
    getCourse(courseId, signal),
  );
  const back = (
    <Link className="back-link" to="/creator/assigned">
      <Icon name="arrowLeft" size={16} /> My assigned courses
    </Link>
  );
  if (course.status === 'loading') return <LoadingState label="Loading course…" />;
  if (course.status === 'error') {
    const hidden = course.error instanceof ApiError && course.error.status === 404;
    return (
      <>
        {back}
        {hidden ? (
          <EmptyState
            title="Course not available"
            message="You do not have access to this course, or your access was revoked."
          />
        ) : (
          <ErrorState title="Course could not be loaded" message={errorMessage(course.error)} />
        )}
      </>
    );
  }
  const c = course.data;
  const permission = c.access.permission;
  return (
    <>
      {back}
      <CourseHeader course={c} />
      {permission && (
        <Card title="Your delegated access">
          <ScopeSummary permission={permission} />
          <PermissionChips permission={permission} />
        </Card>
      )}
      <AssignedModules
        courseId={c.id}
        versionId={permission?.courseVersionId ?? c.draftVersionId}
      />
      <RestrictedNote title="Delegated access.">
        You cannot publish this course, change its structure, assign learners, see learner data or
        give access to others. Video and quiz editing arrive with content management.
      </RestrictedNote>
    </>
  );
}

function AssignedModules({ courseId, versionId }: { courseId: string; versionId: string | null }) {
  const version = useResource(`assigned-version|${courseId}|${versionId}`, (signal) =>
    versionId ? getCourseVersion(courseId, versionId, signal) : Promise.resolve(null),
  );
  return (
    <Card title="Modules you can work on">
      {version.status === 'loading' && <LoadingState label="Loading modules…" />}
      {version.status === 'error' && (
        <p className="alert alert-error">{errorMessage(version.error)}</p>
      )}
      {version.status === 'ok' &&
        (!version.data || version.data.modules.length === 0 ? (
          <p className="muted">No modules are available to you yet.</p>
        ) : (
          <>
            <ol className="module-list" aria-label="Modules">
              {version.data.modules.map((m) => (
                <li key={m.id}>
                  <span>
                    <span className="module-order" aria-hidden="true">
                      {m.sequenceOrder}
                    </span>
                    {m.title}
                  </span>
                </li>
              ))}
            </ol>
            {version.data.restricted && (
              <p className="muted">Other modules of this course are not shared with you.</p>
            )}
          </>
        ))}
    </Card>
  );
}

/** Figma "My Own Courses" — Independent (Admin-authorized) access only. */
export function CreatorOwnCoursesPage() {
  return (
    <OwnedCoursesPage
      basePath="/creator/courses"
      title="My own courses"
      description="Courses you create and publish independently. They need no Teacher approval and are separate from courses Teachers share with you."
      noAccessText="Independent course creation needs an entitlement authorized by an administrator. Courses Teachers share with you are under My Assigned Courses."
    />
  );
}

export function CreatorOwnCourseDetailPage() {
  return (
    <OwnedCourseDetailPage
      backPath="/creator/courses"
      backLabel="My own courses"
      extra={(course, version) => (
        <>
          <LessonQuizLinks coursePath="/creator/courses" course={course} version={version} />
          <LessonCheckpointLinks coursePath="/creator/courses" course={course} version={version} />
        </>
      )}
    />
  );
}
