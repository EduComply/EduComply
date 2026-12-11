import { useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '@/auth/authContext';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui';
import { Icon } from '@/components/icons';
import { ConfirmDialog } from '@/features/admin/components';
import { errorMessage, useResource } from '@/features/admin/useResource';
import { formatDate, formatDateTime } from '@/lib/format';
import {
  COURSE_STATUS_LABEL,
  createCourse,
  ENTITLEMENT_STATE_LABEL,
  listOwnedCourses,
  PERMISSION_LABELS,
  type Course,
  type CourseStatus,
  type CreatorPermission,
  type EffectivePermissions,
  type EffectiveState,
} from './accessApi';

const STATE_CLASS: Record<EffectiveState, string> = {
  NONE: 'status-none',
  PENDING: 'status-pending',
  NOT_YET_VALID: 'status-pending',
  ACTIVE: 'status-active',
  EXPIRED: 'status-expired',
  REVOKED: 'status-revoked',
  ACCOUNT_INACTIVE: 'status-revoked',
  ROLE_NOT_ELIGIBLE: 'status-none',
};

export function EntitlementBadge({ state }: { state: EffectiveState }) {
  return (
    <span className={`status-pill ${STATE_CLASS[state]}`}>{ENTITLEMENT_STATE_LABEL[state]}</span>
  );
}

export function CourseStatusBadge({ status }: { status: CourseStatus }) {
  const cls =
    status === 'PUBLISHED'
      ? 'status-active'
      : status === 'DRAFT'
        ? 'status-none'
        : 'status-expired';
  return <span className={`status-pill ${cls}`}>{COURSE_STATUS_LABEL[status]}</span>;
}

/** Permitted actions of a delegated grant as chips (Figma 322:526). */
export function PermissionChips({ permission }: { permission: CreatorPermission }) {
  return (
    <ul className="chip-list" aria-label="Permitted actions">
      {PERMISSION_LABELS.filter((p) => permission[p.key]).map((p) => (
        <li key={p.key} className="chip">
          {p.label}
        </li>
      ))}
    </ul>
  );
}

export function ScopeSummary({ permission }: { permission: CreatorPermission }) {
  if (permission.scopeType === 'ENTIRE_COURSE') {
    return <span className="muted">Entire course (all modules, now and in future)</span>;
  }
  return (
    <span className="muted">
      Selected modules ·{' '}
      {permission.modules.map((m) => `Module ${m.sequenceOrder}: ${m.title}`).join(', ')}
    </span>
  );
}

/** Clearly identified restriction (never a fake disabled feature). */
export function RestrictedNote({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="restricted-note" role="note">
      <Icon name="shield" />
      <p>
        <strong>{title}</strong> {children}
      </p>
    </div>
  );
}

/** Entitlement status card for Teacher and Course Creator dashboards (real, from the API). */
export function EntitlementSummary({
  permissions,
  independentLabel,
}: {
  permissions: EffectivePermissions;
  independentLabel: string;
}) {
  const e = permissions.entitlement;
  return (
    <div className="stack">
      <p>
        <EntitlementBadge state={e.status} />{' '}
        <span className="muted">
          {e.effective
            ? `${independentLabel}: ${e.canPublishCourse ? 'create and publish courses' : 'create courses (publishing not included)'}`
            : 'You cannot create courses until an administrator authorizes access.'}
        </span>
      </p>
      {(e.validFrom || e.expiresAt) && (
        <p className="muted">
          {e.validFrom && <>Valid from {formatDateTime(e.validFrom)}. </>}
          {e.expiresAt ? <>Expires {formatDateTime(e.expiresAt)}.</> : e.effective && 'No expiry.'}
        </p>
      )}
    </div>
  );
}

/** Thumbnail colours (Figma "My Courses" 319:589); picked from the course id, not invented data. */
const THUMBS = ['thumb-amber', 'thumb-violet', 'thumb-green', 'thumb-teal', 'thumb-slate'];
const thumbFor = (id: string) =>
  THUMBS[[...id].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % THUMBS.length]!;

type StatusFilter = 'ALL' | CourseStatus;
const FILTERS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'ALL', label: 'All' },
  { value: 'DRAFT', label: 'Draft' },
  { value: 'PUBLISHED', label: 'Published' },
  { value: 'ARCHIVED', label: 'Archived' },
];

/**
 * Owned-course list (Figma "My Courses" 319:589) for Teachers and Independent Creators:
 * search, status filters with counts, and a course table. Learner and completion figures come
 * with learner assignments (Sprint 3), so they show "–" rather than invented numbers.
 */
export function OwnedCourseList({ basePath }: { basePath: string }) {
  const courses = useResource('owned-courses', (signal) =>
    listOwnedCourses({ limit: 100 }, signal),
  );
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<StatusFilter>('ALL');
  if (courses.status === 'loading') return <LoadingState label="Loading your courses…" />;
  if (courses.status === 'error') {
    return (
      <ErrorState
        title="Courses could not be loaded"
        message={errorMessage(courses.error)}
        action={
          <button type="button" className="btn btn-secondary" onClick={courses.reload}>
            Try again
          </button>
        }
      />
    );
  }
  const all = courses.data.data;
  if (all.length === 0) {
    return (
      <EmptyState icon="book" title="No courses yet" message="Courses you create appear here." />
    );
  }
  const count = (f: StatusFilter) => all.filter((c) => f === 'ALL' || c.status === f).length;
  const q = query.trim().toLowerCase();
  const shown = all.filter(
    (c) =>
      (filter === 'ALL' || c.status === filter) &&
      (!q || c.title.toLowerCase().includes(q) || c.courseCode.toLowerCase().includes(q)),
  );

  return (
    <>
      <div className="course-toolbar">
        <label className="search-field">
          <Icon name="search" size={16} />
          <span className="sr-only">Search your courses</span>
          <input
            type="search"
            className="input"
            placeholder="Search your courses"
            value={query}
            maxLength={100}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <div className="segmented" role="group" aria-label="Filter by status">
          {FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              aria-pressed={filter === f.value}
              onClick={() => setFilter(f.value)}
            >
              {f.label} <span className="segmented-count">{count(f.value)}</span>
            </button>
          ))}
        </div>
      </div>
      {shown.length === 0 ? (
        <EmptyState
          icon="search"
          title="No matching courses"
          message="Try another search or status filter."
        />
      ) : (
        <div className="table-wrap">
          <table className="data-table course-table">
            <caption className="sr-only">Your courses</caption>
            <thead>
              <tr>
                <th scope="col">Course</th>
                <th scope="col">Code</th>
                <th scope="col">Version</th>
                <th scope="col">Learners</th>
                <th scope="col">Completion</th>
                <th scope="col">Status</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((c: Course) => (
                <tr key={c.id}>
                  <td>
                    <div className="course-cell">
                      <span className={`course-thumb ${thumbFor(c.id)}`} aria-hidden="true">
                        <Icon name="book" size={20} />
                      </span>
                      <div>
                        <p className="course-cell-title">{c.title}</p>
                        {c.description && <p className="muted clamp-2">{c.description}</p>}
                        <p className="muted">
                          {c.status === 'ARCHIVED' && c.archivedAt
                            ? `Archived ${formatDate(c.archivedAt)}`
                            : `Updated ${formatDate(c.updatedAt)}`}
                        </p>
                      </div>
                    </div>
                  </td>
                  <td>{c.courseCode}</td>
                  <td>{c.latestVersionNumber ? `v${c.latestVersionNumber}` : '–'}</td>
                  <td>–</td>
                  <td>–</td>
                  <td>
                    <CourseStatusBadge status={c.status} />
                  </td>
                  <td>
                    <Link
                      className="btn-link"
                      to={`${basePath}/${c.id}`}
                      aria-label={`View details of ${c.title}`}
                    >
                      View details
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/**
 * Create-course form (Figma "Create Course — Step 1 Basic Information"). Only the basic
 * information step exists in this phase; the owner is always the signed-in user (server).
 */
export function CreateCourseForm({
  onCreated,
  submitLabel = 'Create course',
  footer,
}: {
  onCreated: (course: Course) => void;
  submitLabel?: string;
  /** Extra buttons next to the submit button (e.g. the wizard's Cancel). */
  footer?: ReactNode;
}) {
  const { state } = useAuth();
  const me = state.status === 'authenticated' ? state.user : null;
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [courseCode, setCourseCode] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleError = touched && title.trim().length === 0 ? 'Enter a course title.' : null;
  const codeError =
    touched && courseCode && !/^[A-Za-z0-9][A-Za-z0-9-]{2,19}$/.test(courseCode.trim())
      ? 'Use 3–20 letters, digits or hyphens.'
      : null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!me || !title.trim() || codeError) return;
    setBusy(true);
    setError(null);
    try {
      const course = await createCourse(
        {
          title: title.trim(),
          ...(description.trim() ? { description: description.trim() } : {}),
          ...(courseCode.trim() ? { courseCode: courseCode.trim().toUpperCase() } : {}),
        },
        me.csrfToken,
      );
      onCreated(course);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="stack" onSubmit={(e) => void submit(e)} noValidate>
      <div className="form-grid">
        <div className="form-field">
          <label htmlFor="course-title" className="field-label">
            Course title
          </label>
          <input
            id="course-title"
            className="input"
            value={title}
            maxLength={200}
            aria-invalid={!!titleError}
            aria-describedby={titleError ? 'course-title-error' : undefined}
            onChange={(e) => setTitle(e.target.value)}
          />
          {titleError && (
            <p id="course-title-error" className="field-error">
              {titleError}
            </p>
          )}
        </div>
        <div className="form-field">
          <label htmlFor="course-code" className="field-label">
            Course code <span className="muted">(optional)</span>
          </label>
          <input
            id="course-code"
            className="input"
            value={courseCode}
            maxLength={20}
            placeholder="e.g. RESPECT-101"
            aria-invalid={!!codeError}
            aria-describedby={codeError ? 'course-code-error' : undefined}
            onChange={(e) => setCourseCode(e.target.value)}
          />
          {codeError && (
            <p id="course-code-error" className="field-error">
              {codeError}
            </p>
          )}
        </div>
      </div>
      <div className="form-field">
        <label htmlFor="course-description" className="field-label">
          Description <span className="muted">(optional)</span>
        </label>
        <textarea
          id="course-description"
          className="input textarea"
          rows={3}
          maxLength={5000}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>
      {error && (
        <p role="alert" className="alert alert-error">
          {error}
        </p>
      )}
      <div className="wizard-actions">
        {footer}
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? 'Creating…' : submitLabel}
        </button>
      </div>
      <p className="muted">
        The course starts as draft version 1 owned by you. You can change everything later.
      </p>
    </form>
  );
}

/** Confirmation dialog that requires a reason (recorded in the audit log). */
export function ReasonDialog({
  title,
  confirmLabel,
  children,
  onConfirm,
  onCancel,
}: {
  title: string;
  confirmLabel: string;
  children: ReactNode;
  onConfirm: (reason: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    if (reason.trim().length < 5) {
      setError('Enter a reason of at least 5 characters.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onConfirm(reason.trim());
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <ConfirmDialog
      title={title}
      confirmLabel={confirmLabel}
      busy={busy}
      onCancel={onCancel}
      onConfirm={() => void confirm()}
    >
      {children}
      <label htmlFor="dialog-reason" className="field-label">
        Reason <span className="muted">(recorded in the audit log)</span>
      </label>
      <textarea
        id="dialog-reason"
        className="input textarea"
        rows={2}
        maxLength={500}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      {error && (
        <p role="alert" className="field-error">
          {error}
        </p>
      )}
    </ConfirmDialog>
  );
}
