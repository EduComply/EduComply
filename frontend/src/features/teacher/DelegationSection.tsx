import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useAuth } from '@/auth/authContext';
import { Card, LoadingState } from '@/components/ui';
import { Icon } from '@/components/icons';
import {
  grantPermission,
  listCoursePermissions,
  PERMISSION_LABELS,
  revokePermission,
  searchCourseCreators,
  updatePermission,
  type Course,
  type CourseVersion,
  type CreatorPermission,
  type PermissionFlags,
  type ScopeType,
  type UserSummary,
} from '@/features/access/accessApi';
import {
  PermissionChips,
  ReasonDialog,
  RestrictedNote,
  ScopeSummary,
} from '@/features/access/components';
import { errorMessage, useResource } from '@/features/admin/useResource';
import { formatDateTime } from '@/lib/format';

/**
 * Teacher: Course Creator permissions on an owned course (Figma 322:526 "Course permissions"
 * and 331:968 "Grant Course Creator access"). Server-side: owner TEACHER with an entitlement
 * to grant/update; revoke is always possible for the owner.
 */
export function DelegationSection({
  course,
  version,
}: {
  course: Course;
  version: CourseVersion | null;
}) {
  const [rev, setRev] = useState(0);
  const [showHistory, setShowHistory] = useState(false);
  const list = useResource(`course-perms|${course.id}|${rev}|${showHistory}`, (signal) =>
    listCoursePermissions(course.id, showHistory, signal),
  );
  const [editing, setEditing] = useState<CreatorPermission | 'new' | null>(null);
  const [revoking, setRevoking] = useState<CreatorPermission | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { state } = useAuth();
  const me = state.status === 'authenticated' ? state.user : null;
  const canManage = course.access.actions.includes('delegation.manage');
  const done = (message: string) => {
    setEditing(null);
    setRevoking(null);
    setNotice(message);
    setRev((r) => r + 1);
  };

  return (
    <Card
      title="Course Creator permissions"
      actions={
        canManage && (
          <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>
            Grant access
          </button>
        )
      }
    >
      <p className="muted">Grant, update or revoke access to this course or selected modules.</p>
      {!canManage && (
        <RestrictedNote title="Granting is unavailable.">
          You need an active entitlement to grant or change access (you can still revoke).
        </RestrictedNote>
      )}
      {notice && (
        <p role="status" className="alert alert-success">
          {notice}
        </p>
      )}
      {list.status === 'loading' && <LoadingState label="Loading permissions…" />}
      {list.status === 'error' && <p className="alert alert-error">{errorMessage(list.error)}</p>}
      {list.status === 'ok' &&
        (list.data.data.length === 0 ? (
          <p className="muted">No Course Creator has access to this course.</p>
        ) : (
          <div>
            {list.data.data.map((p) => (
              <article
                key={p.id}
                className={`permission-item ${p.status === 'REVOKED' ? 'is-revoked' : ''}`}
                aria-label={`${p.creator?.displayName ?? 'Course Creator'} — ${p.status.toLowerCase()}`}
              >
                <div>
                  <h4>{p.creator?.displayName ?? 'Course Creator'}</h4>
                  <ScopeSummary permission={p} />
                  <PermissionChips permission={p} />
                  <p className="muted">
                    Granted {formatDateTime(p.grantedAt)}
                    {p.revokedAt &&
                      ` · revoked ${formatDateTime(p.revokedAt)}${p.revocationReason ? ` (${p.revocationReason})` : ''}`}
                  </p>
                </div>
                <div className="permission-actions">
                  <span
                    className={`status-pill ${p.status === 'ACTIVE' ? 'status-active' : 'status-revoked'}`}
                  >
                    {p.status === 'ACTIVE' ? 'Active' : 'Revoked'}
                  </span>
                  {p.status === 'ACTIVE' && canManage && (
                    <button type="button" className="btn-link" onClick={() => setEditing(p)}>
                      Update
                    </button>
                  )}
                  {p.status === 'ACTIVE' && (
                    <button
                      type="button"
                      className="btn-link danger"
                      onClick={() => setRevoking(p)}
                    >
                      Revoke access
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
        ))}
      <label className="inline-check">
        <input
          type="checkbox"
          checked={showHistory}
          onChange={(e) => setShowHistory(e.target.checked)}
        />{' '}
        Show revoked and superseded grants (permission history)
      </label>
      <div className="privacy-note" role="note">
        <Icon name="shield" />
        Course Creators never see learner names, progress, quiz marks or assessment results, and
        cannot publish, assign learners or grant access to others.
      </div>

      {editing && me && (
        <GrantDialog
          course={course}
          version={version}
          existing={editing === 'new' ? null : editing}
          csrfToken={me.csrfToken}
          onCancel={() => setEditing(null)}
          onSaved={(p) =>
            done(
              editing === 'new'
                ? `Access granted to ${p.creator?.displayName ?? 'the Course Creator'}.`
                : 'Permissions saved. The previous grant is kept in the history.',
            )
          }
        />
      )}
      {revoking && me && (
        <ReasonDialog
          title="Revoke access"
          confirmLabel="Revoke access"
          onCancel={() => setRevoking(null)}
          onConfirm={async (reason) => {
            await revokePermission(revoking.id, reason, me.csrfToken);
            done('Access revoked. It ends on the Course Creator’s next request.');
          }}
        >
          <p>
            Revoke <strong>{revoking.creator?.displayName}</strong>’s access to{' '}
            <strong>{course.title}</strong>?
          </p>
        </ReasonDialog>
      )}
    </Card>
  );
}

function GrantDialog({
  course,
  version,
  existing,
  csrfToken,
  onCancel,
  onSaved,
}: {
  course: Course;
  version: CourseVersion | null;
  existing: CreatorPermission | null;
  csrfToken: string;
  onCancel: () => void;
  onSaved: (p: CreatorPermission) => void;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const modules = version?.modules ?? [];
  const [creator, setCreator] = useState<UserSummary | null>(existing?.creator ?? null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<UserSummary[] | null>(null);
  const [scope, setScope] = useState<ScopeType>(existing?.scopeType ?? 'ENTIRE_COURSE');
  const [selected, setSelected] = useState<string[]>(existing?.modules.map((m) => m.id) ?? []);
  const [flags, setFlags] = useState<PermissionFlags>({
    canView: true,
    canEditVideos: existing?.canEditVideos ?? true,
    canEditQuizzes: existing?.canEditQuizzes ?? false,
    canSubmit: existing?.canSubmit ?? true,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Focus moves into the dialog and returns to the opener when it closes.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    dialog.current?.querySelector<HTMLElement>('input:not([disabled]), button')?.focus();
    return () => opener?.focus?.();
  }, []);

  const search = async () => {
    setError(null);
    try {
      setResults((await searchCourseCreators(query.trim())).data);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && !busy) {
      e.stopPropagation();
      onCancel();
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!creator) {
      setError('Choose a Course Creator.');
      return;
    }
    if (scope === 'SELECTED_MODULES' && selected.length === 0) {
      setError('Select at least one module.');
      return;
    }
    setBusy(true);
    setError(null);
    const body = {
      ...flags,
      scopeType: scope,
      ...(scope === 'SELECTED_MODULES'
        ? { courseVersionId: version!.id, moduleIds: selected }
        : {}),
    };
    try {
      const saved = existing
        ? await updatePermission(existing.id, body, csrfToken)
        : await grantPermission(course.id, { ...body, creatorId: creator.id }, csrfToken);
      onSaved(saved);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <div className="dialog-backdrop">
      <div
        ref={dialog}
        className="dialog dialog-wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={onKeyDown}
      >
        <h2 id={titleId}>
          {existing ? 'Update Course Creator access' : 'Grant Course Creator access'}
        </h2>
        <form className="dialog-body stack" onSubmit={(e) => void submit(e)} noValidate>
          <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="field-label">1. Course Creator</legend>
            {creator ? (
              <p>
                <strong>{creator.displayName}</strong> · {creator.email}{' '}
                {!existing && (
                  <button type="button" className="btn-link" onClick={() => setCreator(null)}>
                    Change
                  </button>
                )}
              </p>
            ) : (
              <>
                <div className="toolbar">
                  <label htmlFor="creator-search" className="sr-only">
                    Search Course Creators by name or email
                  </label>
                  <input
                    id="creator-search"
                    className="input"
                    type="search"
                    placeholder="Search Course Creators"
                    value={query}
                    maxLength={100}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                  <button type="button" className="btn btn-secondary" onClick={() => void search()}>
                    Search
                  </button>
                </div>
                {results && results.length === 0 && (
                  <p className="muted">No active Course Creators found.</p>
                )}
                {results && results.length > 0 && (
                  <ul className="module-list" aria-label="Course Creators">
                    {results.map((r) => (
                      <li key={r.id}>
                        <span>
                          {r.displayName} <span className="muted">· {r.email}</span>
                        </span>
                        <button type="button" className="btn-link" onClick={() => setCreator(r)}>
                          Choose
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </fieldset>

          <p className="field-label">2. Course</p>
          <p>
            {course.title} <span className="muted">({course.courseCode})</span>
          </p>

          <fieldset className="option-grid">
            <legend className="field-label">3. Access scope</legend>
            <label className="option-card">
              <input
                type="radio"
                name="scope"
                checked={scope === 'ENTIRE_COURSE'}
                onChange={() => setScope('ENTIRE_COURSE')}
              />
              <span>
                <strong>Entire course</strong>
                <span className="muted">All modules, now and in future</span>
              </span>
            </label>
            <label className="option-card">
              <input
                type="radio"
                name="scope"
                checked={scope === 'SELECTED_MODULES'}
                disabled={!version || modules.length === 0}
                onChange={() => setScope('SELECTED_MODULES')}
              />
              <span>
                <strong>Selected modules</strong>
                <span className="muted">
                  {modules.length === 0
                    ? 'Add modules to the draft version first'
                    : 'Only the modules you tick; new modules are not added'}
                </span>
              </span>
            </label>
          </fieldset>
          {scope === 'SELECTED_MODULES' && (
            <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
              <legend className="sr-only">Modules</legend>
              {modules.map((m) => (
                <label key={m.id} className="answer">
                  <input
                    type="checkbox"
                    checked={selected.includes(m.id)}
                    onChange={(e) =>
                      setSelected((s) =>
                        e.target.checked ? [...s, m.id] : s.filter((x) => x !== m.id),
                      )
                    }
                  />{' '}
                  Module {m.sequenceOrder}: {m.title}
                </label>
              ))}
            </fieldset>
          )}

          <fieldset className="option-grid">
            <legend className="field-label">4. Permitted actions</legend>
            {PERMISSION_LABELS.map((p) => (
              <label key={p.key} className="option-card">
                <input
                  type="checkbox"
                  checked={flags[p.key]}
                  disabled={p.key === 'canView'}
                  onChange={(e) => setFlags((f) => ({ ...f, [p.key]: e.target.checked }))}
                />
                <span>
                  <strong>{p.label}</strong>
                  {p.key === 'canView' && <span className="muted">Included in every grant</span>}
                </span>
              </label>
            ))}
          </fieldset>

          <div className="privacy-note" role="note">
            <Icon name="shield" />
            Creators never see learner names, progress, quiz marks or assessment results.
          </div>
          {error && (
            <p role="alert" className="alert alert-error">
              {error}
            </p>
          )}
          <div className="dialog-actions">
            <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={busy}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Saving…' : 'Save permissions'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
