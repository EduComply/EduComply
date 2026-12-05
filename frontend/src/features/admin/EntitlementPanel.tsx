import { useState, type FormEvent } from 'react';
import { useAuth } from '@/auth/authContext';
import { LoadingState } from '@/components/ui';
import {
  activateEntitlement,
  authorizeEntitlement,
  getUserEntitlements,
  revokeEntitlement,
  type Entitlement,
} from '@/features/access/accessApi';
import { EntitlementBadge, ReasonDialog } from '@/features/access/components';
import { formatDateTime } from '@/lib/format';
import type { AdminUser } from './adminApi';
import { errorMessage, useResource } from './useResource';

/** <input type="datetime-local"> value → ISO string with the browser's offset. */
const toIso = (local: string) => (local ? new Date(local).toISOString() : undefined);

/**
 * Admin access entitlement management for one Teacher or Course Creator (Figma Admin
 * "Access Control"; new screen built from the design system). An Admin authorization record —
 * no payment is created or shown as verified.
 */
export function EntitlementPanel({ user }: { user: AdminUser }) {
  const role = user.roles[0];
  if (role !== 'TEACHER' && role !== 'COURSE_CREATOR') {
    return (
      <p className="muted">
        Course creation entitlements apply to Teachers and Course Creators only. This account is not
        eligible.
      </p>
    );
  }
  return <EntitlementManager user={user} role={role} />;
}

function EntitlementManager({
  user,
  role,
}: {
  user: AdminUser;
  role: 'TEACHER' | 'COURSE_CREATOR';
}) {
  const { state } = useAuth();
  const me = state.status === 'authenticated' ? state.user : null;
  const [version, setVersion] = useState(0);
  const list = useResource(`entitlements|${user.id}|${version}`, (signal) =>
    getUserEntitlements(user.id, signal),
  );
  const [dialog, setDialog] = useState<{ kind: 'activate' | 'revoke'; e: Entitlement } | null>(
    null,
  );
  const [notice, setNotice] = useState<string | null>(null);

  if (list.status === 'loading') return <LoadingState label="Loading entitlements…" />;
  if (list.status === 'error') {
    return (
      <p className="alert alert-error">Entitlements unavailable: {errorMessage(list.error)}</p>
    );
  }

  const entitlements = list.data.data;
  const open = entitlements.find((e) => e.status === 'PENDING' || e.status === 'ACTIVE');
  const done = (message: string) => {
    setDialog(null);
    setNotice(message);
    setVersion((v) => v + 1);
  };

  return (
    <div className="stack">
      <p className="muted">
        {role === 'TEACHER'
          ? 'Authorizes this Teacher to create and publish their own courses and to delegate content work.'
          : 'Independent access: this Course Creator may create, publish and manage their own courses. Delegated access granted by Teachers is separate and unaffected.'}
      </p>
      {notice && (
        <p role="status" className="alert alert-success">
          {notice}
        </p>
      )}

      {entitlements.length === 0 ? (
        <p className="muted">No entitlement has been authorized yet.</p>
      ) : (
        <ul className="module-list" aria-label="Entitlement history">
          {entitlements.map((e) => (
            <li key={e.id}>
              <div>
                <EntitlementBadge state={e.effectiveStatus} />{' '}
                <strong>{e.canPublishCourse ? 'Create and publish' : 'Create'} courses</strong>
                <br />
                <span className="muted">
                  {e.source === 'DEVELOPMENT_FIXTURE'
                    ? 'Development fixture'
                    : 'Admin authorization'}
                  {e.grantedBy ? ` by ${e.grantedBy.displayName}` : ''} ·{' '}
                  {formatDateTime(e.grantedAt)}
                  {' · '}valid from {formatDateTime(e.validFrom)}
                  {e.expiresAt ? ` until ${formatDateTime(e.expiresAt)}` : ', no expiry'}
                  {e.revokedAt
                    ? ` · revoked ${formatDateTime(e.revokedAt)}${e.revocationReason ? ` (“${e.revocationReason}”)` : ''}`
                    : ''}
                </span>
              </div>
              {(e.status === 'PENDING' || e.status === 'ACTIVE') && (
                <div className="permission-actions">
                  {e.status === 'PENDING' && (
                    <button
                      type="button"
                      className="btn-link"
                      onClick={() => setDialog({ kind: 'activate', e })}
                    >
                      Activate
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-link danger"
                    onClick={() => setDialog({ kind: 'revoke', e })}
                  >
                    Revoke
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {!open && user.isActive && me && (
        <AuthorizeForm
          userId={user.id}
          csrfToken={me.csrfToken}
          onDone={() => done('Entitlement authorized. The change is recorded in the audit log.')}
        />
      )}
      {!user.isActive && <p className="muted">Activate the account before authorizing access.</p>}

      {dialog && me && (
        <ReasonDialog
          title={dialog.kind === 'activate' ? 'Activate entitlement' : 'Revoke entitlement'}
          confirmLabel={dialog.kind === 'activate' ? 'Activate' : 'Revoke'}
          onCancel={() => setDialog(null)}
          onConfirm={async (reason) => {
            if (dialog.kind === 'activate') {
              await activateEntitlement(dialog.e.id, reason, me.csrfToken);
              done('Entitlement activated.');
            } else {
              await revokeEntitlement(dialog.e.id, reason, me.csrfToken);
              done('Entitlement revoked. Delegated permissions from Teachers are not affected.');
            }
          }}
        >
          <p>
            {dialog.kind === 'activate' ? 'Activate' : 'Revoke'} course creation access for{' '}
            <strong>{user.displayName}</strong>?
          </p>
          {dialog.kind === 'revoke' && (
            <p className="muted">Access ends on their next request. History is kept.</p>
          )}
        </ReasonDialog>
      )}
    </div>
  );
}

function AuthorizeForm({
  userId,
  csrfToken,
  onDone,
}: {
  userId: string;
  csrfToken: string;
  onDone: () => void;
}) {
  const [canPublish, setCanPublish] = useState(true);
  const [activate, setActivate] = useState(true);
  const [validFrom, setValidFrom] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (reason.trim().length < 5) {
      setError('Enter a reason of at least 5 characters.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await authorizeEntitlement(
        userId,
        {
          canCreateCourse: true,
          canPublishCourse: canPublish,
          activate,
          ...(validFrom ? { validFrom: toIso(validFrom)! } : {}),
          expiresAt: toIso(expiresAt) ?? null,
          reason: reason.trim(),
        },
        csrfToken,
      );
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="stack" onSubmit={(e) => void submit(e)} noValidate>
      <h4 className="card-title">Authorize access</h4>
      <fieldset className="option-grid">
        <legend className="sr-only">Permissions</legend>
        <label className="option-card">
          <input type="checkbox" checked disabled />
          <span>
            <strong>Create courses</strong>
            <span className="muted">Always included</span>
          </span>
        </label>
        <label className="option-card">
          <input
            type="checkbox"
            checked={canPublish}
            onChange={(e) => setCanPublish(e.target.checked)}
          />
          <span>
            <strong>Publish courses</strong>
            <span className="muted">Publish own courses without further approval</span>
          </span>
        </label>
        <label className="option-card">
          <input
            type="checkbox"
            checked={activate}
            onChange={(e) => setActivate(e.target.checked)}
          />
          <span>
            <strong>Activate now</strong>
            <span className="muted">Otherwise it stays pending until activated</span>
          </span>
        </label>
      </fieldset>
      <div className="form-grid">
        <div className="form-field">
          <label htmlFor="ent-from" className="field-label">
            Valid from <span className="muted">(optional, default now)</span>
          </label>
          <input
            id="ent-from"
            type="datetime-local"
            className="input"
            value={validFrom}
            onChange={(e) => setValidFrom(e.target.value)}
          />
        </div>
        <div className="form-field">
          <label htmlFor="ent-until" className="field-label">
            Expires <span className="muted">(optional)</span>
          </label>
          <input
            id="ent-until"
            type="datetime-local"
            className="input"
            value={expiresAt}
            onChange={(e) => setExpiresAt(e.target.value)}
          />
        </div>
      </div>
      <div className="form-field">
        <label htmlFor="ent-reason" className="field-label">
          Reason <span className="muted">(required, recorded in the audit log)</span>
        </label>
        <textarea
          id="ent-reason"
          className="input textarea"
          rows={2}
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </div>
      <p className="muted">
        This is an access authorization, not a payment record. Payment management arrives in a later
        phase.
      </p>
      {error && (
        <p role="alert" className="alert alert-error">
          {error}
        </p>
      )}
      <div>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? 'Authorizing…' : 'Authorize access'}
        </button>
      </div>
    </form>
  );
}
