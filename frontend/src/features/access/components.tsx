import { useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '@/auth/authContext';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui';
import { Icon } from '@/components/icons';
import { ConfirmDialog } from '@/features/admin/components';
import { errorMessage, useResource } from '@/features/admin/useResource';
import { formatDateTime } from '@/lib/format';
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

/** Owned-course list (Figma "My Courses" 319:589) for Teachers and Independent Creators. */
export function OwnedCourseList({ basePath }: { basePath: string }) {
  const courses = useResource('owned-courses', (signal) => listOwnedCourses({ limit: 50 }, signal));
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
  if (courses.data.data.length === 0) {
    return (
      <EmptyState icon="book" title="No courses yet" message="Courses you create appear here." />
    );
  }
  return (
    <div className="table-wrap">
      <table className="data-table">
        <caption className="sr-only">Your courses</caption>
        <thead>
          <tr>
            <th scope="col">Course</th>
            <th scope="col">Code</th>
            <th scope="col">Status</th>
            <th scope="col">Version</th>
            <th scope="col">Created</th>
            <th scope="col">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {courses.data.data.map((c: Course) => (
            <tr key={c.id}>
              <td className="strong">{c.title}</td>
              <td>{c.courseCode}</td>
              <td>
                <CourseStatusBadge status={c.status} />
              </td>
              <td>{c.latestVersionNumber ? `v${c.latestVersionNumber}` : '—'}</td>
              <td>{formatDateTime(c.createdAt)}</td>
              <td>
                <Link to={`${basePath}/${c.id}`} aria-label={`Open ${c.title}`}>
                  Open
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Create-course form (Figma "Create Course — Step 1 Basic Information"). Only the basic
 * information step exists in this phase; the owner is always the signed-in user (server).
 */
export function CreateCourseForm({ onCreated }: { onCreated: (course: Course) => void }) {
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
      <div>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? 'Creating…' : 'Create course'}
        </button>
      </div>
      <p className="muted">
        The course starts as draft version 1 owned by you. Videos, quizzes and publishing arrive in
        later phases.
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
