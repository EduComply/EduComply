import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '@/auth/authContext';
import { Card, EmptyState, ErrorState, LoadingState } from '@/components/ui';
import { Icon } from '@/components/icons';
import {
  createModule,
  getCourse,
  getCourseVersion,
  getMyPermissions,
  type Course,
  type CourseVersion,
} from '@/features/access/accessApi';
import {
  CourseStatusBadge,
  EntitlementBadge,
  OwnedCourseList,
  RestrictedNote,
} from '@/features/access/components';
import { errorMessage, useResource } from '@/features/admin/useResource';
import { ApiError } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { thumbFor } from '@/features/access/thumbs';

/**
 * "My Courses" for course owners (Teacher: Figma 319:589; Independent Course Creator: "My Own
 * Courses"). Creating requires an effective entitlement, which the server checks again.
 */
export function OwnedCoursesPage({
  basePath,
  title,
  description,
  noAccessText,
}: {
  basePath: string;
  title: string;
  description: string;
  noAccessText: ReactNode;
}) {
  const perms = useResource('my-permissions', (signal) => getMyPermissions(signal));
  const canCreate = perms.status === 'ok' && perms.data.capabilities.includes('course.create');

  return (
    <>
      <div className="page-header">
        <div>
          <h2 className="page-title">{title}</h2>
          <p className="muted page-description">{description}</p>
        </div>
        {canCreate && (
          <div className="page-actions">
            <Link className="btn btn-primary" to={`${basePath}/new`}>
              Create new course
            </Link>
          </div>
        )}
      </div>

      {perms.status === 'ok' && !canCreate && (
        <RestrictedNote title="Course creation is not available.">
          <EntitlementBadge state={perms.data.entitlement.status} /> {noAccessText}
        </RestrictedNote>
      )}

      <OwnedCourseList basePath={basePath} />
    </>
  );
}

/** Course detail for the owner: metadata, draft version modules and (Teacher) delegation. */
export function OwnedCourseDetailPage({
  backPath,
  backLabel,
  extra,
}: {
  backPath: string;
  backLabel: string;
  /** Rendered below the modules, e.g. the Teacher's Course Creator permissions. */
  extra?: (course: Course, version: CourseVersion | null) => ReactNode;
}) {
  const { courseId = '' } = useParams();
  const course = useResource(`course|${courseId}`, (signal) => getCourse(courseId, signal));
  const back = (
    <Link className="back-link" to={backPath}>
      <Icon name="arrowLeft" size={16} /> {backLabel}
    </Link>
  );

  if (course.status === 'loading') return <LoadingState label="Loading course…" />;
  if (course.status === 'error') {
    const notFound = course.error instanceof ApiError && course.error.status === 404;
    return (
      <>
        {back}
        {notFound ? (
          <EmptyState
            title="Course not found"
            message="The course does not exist or you do not have access to it."
          />
        ) : (
          <ErrorState title="Course could not be loaded" message={errorMessage(course.error)} />
        )}
      </>
    );
  }
  const c = course.data;
  return (
    <>
      {back}
      <OwnedCourseBody course={c} extra={extra} />
    </>
  );
}

/**
 * Course hero (Figma 319:1126 / 357:1420): thumbnail, title, status, code, description, figures
 * and actions. Figures the API does not have yet are passed as "–" by the caller.
 */
export function CourseHero({
  course,
  meta,
  stats = [],
  actions,
}: {
  course: Course;
  meta?: ReactNode;
  stats?: Array<{ label: string; value: ReactNode }>;
  actions?: ReactNode;
}) {
  return (
    <section className="course-hero" aria-labelledby="course-hero-title">
      <span className={`course-hero-thumb ${thumbFor(course.id)}`} aria-hidden="true">
        <Icon name="book" size={36} />
      </span>
      <div className="course-hero-body">
        <div className="course-hero-heading">
          <h2 id="course-hero-title" className="page-title">
            {course.title}
          </h2>
          <CourseStatusBadge status={course.status} />
          <span className="muted">{course.courseCode}</span>
        </div>
        {meta}
        {course.description && <p className="course-hero-description">{course.description}</p>}
        {stats.length > 0 && (
          <dl className="course-stats">
            {stats.map((s) => (
              <div key={s.label}>
                <dt>{s.label}</dt>
                <dd>{s.value}</dd>
              </div>
            ))}
          </dl>
        )}
        {actions && <div className="course-hero-actions">{actions}</div>}
      </div>
    </section>
  );
}

/** Owner view: hero, modules of the draft version, learner snapshot and (Teacher) delegation. */
function OwnedCourseBody({
  course,
  extra,
}: {
  course: Course;
  extra?: (course: Course, version: CourseVersion | null) => ReactNode;
}) {
  const versionId = course.draftVersionId;
  const version = useResource(`version|${course.id}|${versionId}`, (signal) =>
    versionId ? getCourseVersion(course.id, versionId, signal) : Promise.resolve(null),
  );
  const modules = version.status === 'ok' ? (version.data?.modules ?? []) : null;
  const canAdd = course.access.actions.includes('module.create') && !!versionId;

  return (
    <>
      <CourseHero
        course={course}
        meta={
          <p className="muted">
            Owner {course.owner?.displayName ?? '–'} · created {formatDate(course.createdAt)}
            {course.latestVersionNumber ? ` · version ${course.latestVersionNumber}` : ''}
          </p>
        }
        stats={[
          { label: 'Modules', value: modules ? modules.length : '–' },
          { label: 'Videos', value: '–' },
          { label: 'Assigned learners', value: '–' },
          { label: 'Avg. completion', value: '–' },
        ]}
        actions={
          canAdd ? (
            <Link className="btn btn-primary" to="setup/2" relative="path">
              Continue course setup
            </Link>
          ) : undefined
        }
      />
      <div className="detail-layout">
        <Card title="Modules & lessons">
          <p className="muted card-subtitle">Lessons play in this order for learners.</p>
          {version.status === 'loading' && <LoadingState label="Loading modules…" />}
          {version.status === 'error' && (
            <p className="alert alert-error">{errorMessage(version.error)}</p>
          )}
          {version.status === 'ok' && (
            <>
              {!modules || modules.length === 0 ? (
                <p className="muted">No modules yet.</p>
              ) : (
                <ol className="module-blocks" aria-label="Modules">
                  {modules.map((m) => (
                    <li key={m.id} className="module-block">
                      <p className="strong">
                        Module {m.sequenceOrder} · {m.title}
                      </p>
                      {m.description && <p className="muted">{m.description}</p>}
                      <p className="muted">Video lessons are added in Training content.</p>
                    </li>
                  ))}
                </ol>
              )}
              {canAdd && (
                <AddModuleForm
                  courseId={course.id}
                  versionId={versionId!}
                  onAdded={version.reload}
                />
              )}
              {!canAdd && course.access.relation === 'OWNER' && (
                <RestrictedNote title="Read-only.">
                  Adding modules needs an active entitlement and a draft version.
                </RestrictedNote>
              )}
            </>
          )}
        </Card>
        <Card title="Learner snapshot">
          <EmptyState
            icon="chart"
            title="No learner data yet"
            message="Completion figures appear once learners are assigned to the published course."
          />
        </Card>
      </div>
      {version.status === 'ok' && extra?.(course, version.data)}
    </>
  );
}

export function AddModuleForm({
  courseId,
  versionId,
  onAdded,
}: {
  courseId: string;
  versionId: string;
  onAdded: () => void;
}) {
  const { state } = useAuth();
  const me = state.status === 'authenticated' ? state.user : null;
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!me) return;
    if (!title.trim()) {
      setError('Enter a module title.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await createModule(courseId, versionId, { title: title.trim() }, me.csrfToken);
      setTitle('');
      onAdded();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="toolbar" onSubmit={(e) => void submit(e)} noValidate>
      <label htmlFor="module-title" className="sr-only">
        New module title
      </label>
      <input
        id="module-title"
        className="input"
        placeholder="New module title"
        maxLength={200}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
      />
      <button type="submit" className="btn btn-primary" disabled={busy}>
        Add module
      </button>
      {error && (
        <p role="alert" className="field-error">
          {error}
        </p>
      )}
    </form>
  );
}
