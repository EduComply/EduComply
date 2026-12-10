import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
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
  CreateCourseForm,
  EntitlementBadge,
  OwnedCourseList,
  RestrictedNote,
} from '@/features/access/components';
import { errorMessage, useResource } from '@/features/admin/useResource';
import { ApiError } from '@/lib/api';
import { formatDateTime } from '@/lib/format';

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
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const perms = useResource('my-permissions', (signal) => getMyPermissions(signal));
  const canCreate = perms.status === 'ok' && perms.data.capabilities.includes('course.create');

  return (
    <>
      <div className="page-header">
        <div>
          <h2 className="page-title">{title}</h2>
          <p className="muted page-description">{description}</p>
        </div>
        {canCreate && !creating && (
          <div className="page-actions">
            <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
              Create new course
            </button>
          </div>
        )}
      </div>

      {perms.status === 'ok' && !canCreate && (
        <RestrictedNote title="Course creation is not available.">
          <EntitlementBadge state={perms.data.entitlement.status} /> {noAccessText}
        </RestrictedNote>
      )}

      {creating && (
        <Card title="Create course — basic information">
          <CreateCourseForm onCreated={(course) => navigate(`${basePath}/${course.id}`)} />
          <button type="button" className="btn btn-secondary" onClick={() => setCreating(false)}>
            Cancel
          </button>
        </Card>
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
      <CourseHeader course={c} />
      <ModulesCard course={c} render={(v) => extra?.(c, v)} />
    </>
  );
}

export function CourseHeader({ course }: { course: Course }) {
  return (
    <Card>
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <h2 className="page-title">{course.title}</h2>
          <p className="muted page-description">
            {course.courseCode} · <CourseStatusBadge status={course.status} /> · Owner{' '}
            {course.owner?.displayName ?? '—'} · Created {formatDateTime(course.createdAt)}
          </p>
          {course.description && <p>{course.description}</p>}
        </div>
      </div>
    </Card>
  );
}

/** Modules of the draft version (or the latest one) with an "add module" form for owners. */
function ModulesCard({
  course,
  render,
}: {
  course: Course;
  render: (version: CourseVersion | null) => ReactNode;
}) {
  const versionId = course.draftVersionId;
  const [rev, setRev] = useState(0);
  const refresh = () => setRev((r) => r + 1);
  const version = useResource(`version|${course.id}|${versionId}|${rev}`, (signal) =>
    versionId ? getCourseVersion(course.id, versionId, signal) : Promise.resolve(null),
  );
  const canAdd = course.access.actions.includes('module.create') && !!versionId;

  return (
    <>
      <Card title={versionId ? 'Modules — draft version' : 'Modules'}>
        {version.status === 'loading' && <LoadingState label="Loading modules…" />}
        {version.status === 'error' && (
          <p className="alert alert-error">{errorMessage(version.error)}</p>
        )}
        {version.status === 'ok' && (
          <>
            {!version.data || version.data.modules.length === 0 ? (
              <p className="muted">No modules yet.</p>
            ) : (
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
            )}
            {canAdd && (
              <AddModuleForm courseId={course.id} versionId={versionId!} onAdded={refresh} />
            )}
            {!canAdd && course.access.relation === 'OWNER' && (
              <RestrictedNote title="Read-only.">
                Adding modules needs an active entitlement and a draft version.
              </RestrictedNote>
            )}
            <p className="muted">
              Video lessons, quizzes and publishing are added in later phases.
            </p>
          </>
        )}
      </Card>
      {version.status === 'ok' && render(version.data)}
    </>
  );
}

function AddModuleForm({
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
