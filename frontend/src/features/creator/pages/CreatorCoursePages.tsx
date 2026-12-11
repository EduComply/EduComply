import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Card, EmptyState, ErrorState, LoadingState } from '@/components/ui';
import { Icon } from '@/components/icons';
import {
  getCourse,
  getCourseVersion,
  getMyDelegatedAccess,
  PERMISSION_LABELS,
  type Course,
  type CreatorPermission,
} from '@/features/access/accessApi';
import { PermissionChips, RestrictedNote } from '@/features/access/components';
import { errorMessage, useResource } from '@/features/admin/useResource';
import {
  CourseHero,
  OwnedCourseDetailPage,
  OwnedCoursesPage,
} from '@/features/shared/OwnedCoursePages';
import { LessonQuizLinks } from '@/features/quizzes/LessonQuizLinks';
import { LessonCheckpointLinks } from '@/features/checkpoints/LessonCheckpointLinks';
import { ApiError } from '@/lib/api';
import { formatDate } from '@/lib/format';

const BANNERS = ['banner-teal', 'banner-amber', 'banner-blue'];
const bannerFor = (id: string) =>
  BANNERS[[...id].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % BANNERS.length]!;

/**
 * Figma 357:1069 "My Assigned Courses" — Teacher-delegated access only, as course cards with
 * the assigned modules and permission scope. Course progress is not tracked yet, so no progress
 * bar is shown (no invented numbers).
 */
export function AssignedCoursesPage() {
  const grants = useResource('my-delegated', (signal) => getMyDelegatedAccess(signal));
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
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
      <div className="course-toolbar">
        <label className="search-field">
          <Icon name="search" size={16} />
          <span className="sr-only">Search your assigned courses</span>
          <input
            type="search"
            className="input"
            placeholder="Search your assigned courses"
            value={query}
            maxLength={100}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>
      <p className="info-banner">
        <Icon name="info" size={18} />
        Only courses a Teacher has shared with you appear here. Access and module scope are set by
        each course’s Teacher.
      </p>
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
          (() => {
            const shown = grants.data.data.filter(
              (p) =>
                !q ||
                (p.courseTitle ?? '').toLowerCase().includes(q) ||
                (p.courseCode ?? '').toLowerCase().includes(q),
            );
            return shown.length === 0 ? (
              <EmptyState icon="search" title="No matching courses" message="Try another search." />
            ) : (
              <ul className="assigned-grid" aria-label="Assigned courses">
                {shown.map((p: CreatorPermission) => (
                  <AssignedCourseCard key={p.id} permission={p} />
                ))}
              </ul>
            );
          })()
        ))}
    </>
  );
}

function AssignedCourseCard({ permission: p }: { permission: CreatorPermission }) {
  const modules = [...p.modules].sort((a, b) => a.sequenceOrder - b.sequenceOrder);
  return (
    <li className="assigned-card">
      <div className={`assigned-banner ${bannerFor(p.courseId)}`} aria-hidden="true">
        <span className="banner-pill">Active access</span>
        <Icon name="book" size={40} />
      </div>
      <div className="assigned-body">
        <h3 className="assigned-title">
          <Link to={`/creator/assigned/${p.courseId}`}>{p.courseTitle}</Link>
        </h3>
        <p className="muted">
          <Icon name="user" size={14} /> Teacher: {p.grantedBy?.displayName ?? '–'}
        </p>
        <p className="eyebrow">Assigned modules</p>
        {p.scopeType === 'ENTIRE_COURSE' ? (
          <p>Entire course</p>
        ) : (
          <ul className="bullet-list">
            {modules.map((m) => (
              <li key={m.id}>
                Module {m.sequenceOrder}: {m.title}
              </li>
            ))}
          </ul>
        )}
        <p className="eyebrow">Permission scope</p>
        <PermissionChips permission={p} />
        <p className="muted">
          {p.courseCode} · shared {formatDate(p.grantedAt)}
        </p>
        <div className="card-actions">
          <Link className="btn btn-secondary" to={`/creator/assigned/${p.courseId}`}>
            Details
          </Link>
        </div>
      </div>
    </li>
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
  const versionId = permission?.courseVersionId ?? c.draftVersionId;
  return (
    <>
      {back}
      <AssignedCourseBody course={c} permission={permission} versionId={versionId} />
    </>
  );
}

/** What the delegated Course Creator may and may not do (Figma 357:1420 "Your permissions"). */
function PermissionList({ permission }: { permission: CreatorPermission | undefined }) {
  const rows: Array<{ label: string; allowed: boolean }> = [
    ...PERMISSION_LABELS.map((p) => ({ label: p.label, allowed: !!permission?.[p.key] })),
    { label: 'Publish the course', allowed: false },
    { label: 'Assign learners', allowed: false },
    { label: 'View learner results', allowed: false },
  ];
  return (
    <ul className="permission-list" aria-label="Your permissions">
      {rows.map((r) => (
        <li key={r.label} className={r.allowed ? 'is-allowed' : 'is-denied'}>
          <Icon name={r.allowed ? 'check' : 'x'} size={16} />
          <span className="sr-only">{r.allowed ? 'Allowed:' : 'Not allowed:'}</span> {r.label}
        </li>
      ))}
    </ul>
  );
}

function AssignedCourseBody({
  course,
  permission,
  versionId,
}: {
  course: Course;
  permission: CreatorPermission | undefined;
  versionId: string | null;
}) {
  const version = useResource(`assigned-version|${course.id}|${versionId}`, (signal) =>
    versionId ? getCourseVersion(course.id, versionId, signal) : Promise.resolve(null),
  );
  const modules = version.status === 'ok' ? (version.data?.modules ?? []) : [];
  return (
    <>
      <CourseHero
        course={course}
        meta={
          <>
            <p className="muted">Teacher: {course.owner?.displayName ?? '–'}</p>
            {permission && (
              <ul className="chip-list" aria-label="Access">
                <li className="chip chip-success">Active access</li>
                <li className="chip">
                  {permission.scopeType === 'ENTIRE_COURSE'
                    ? 'Entire course'
                    : `${permission.modules.length} ${permission.modules.length === 1 ? 'module' : 'modules'} assigned`}
                </li>
                <li className="chip">Granted {formatDate(permission.grantedAt)}</li>
              </ul>
            )}
          </>
        }
      />
      <div className="detail-layout">
        <Card title="Modules">
          <p className="muted card-subtitle">You can work only on modules assigned to you.</p>
          {version.status === 'loading' && <LoadingState label="Loading modules…" />}
          {version.status === 'error' && (
            <p className="alert alert-error">{errorMessage(version.error)}</p>
          )}
          {version.status === 'ok' &&
            (modules.length === 0 ? (
              <p className="muted">No modules are available to you yet.</p>
            ) : (
              <>
                <ol className="module-blocks" aria-label="Modules">
                  {modules.map((m) => (
                    <li key={m.id} className="module-block">
                      <p className="strong">
                        Module {m.sequenceOrder} · {m.title}{' '}
                        <span className="chip">Assigned to you</span>
                      </p>
                      {m.description && <p className="muted">{m.description}</p>}
                    </li>
                  ))}
                </ol>
                {version.data?.restricted && (
                  <p className="muted">
                    <Icon name="shield" size={14} /> Other modules of this course are not shared
                    with you.
                  </p>
                )}
              </>
            ))}
        </Card>
        <Card title="Your permissions">
          <PermissionList permission={permission} />
        </Card>
      </div>
      <RestrictedNote title="Delegated access.">
        You cannot publish this course, change its structure, assign learners, see learner data or
        give access to others. Video and quiz editing open here once video lessons are available.
      </RestrictedNote>
    </>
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
