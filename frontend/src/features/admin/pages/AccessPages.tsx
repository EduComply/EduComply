import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Card, EmptyState, ErrorState, LoadingState } from '@/components/ui';
import { Icon } from '@/components/icons';
import {
  listEntitlements,
  type Entitlement,
  type EntitlementStatus,
} from '@/features/access/accessApi';
import { EntitlementBadge } from '@/features/access/components';
import { formatDateTime } from '@/lib/format';
import { FutureFeature } from '../components';
import { errorMessage, useResource } from '../useResource';

const STATUSES: EntitlementStatus[] = ['ACTIVE', 'PENDING', 'EXPIRED', 'REVOKED'];

/** ADMIN: all access entitlements (Teacher and Independent Course Creator), newest first. */
export function EntitlementsPage() {
  const [status, setStatus] = useState<EntitlementStatus | ''>('');
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const list = useResource(`entitlements|${status}|${cursor ?? ''}`, (signal) =>
    listEntitlements(
      { ...(status ? { status } : {}), limit: 25, ...(cursor ? { cursor } : {}) },
      signal,
    ),
  );

  return (
    <>
      <div className="page-header">
        <div>
          <h2 className="page-title">Access entitlements</h2>
          <p className="muted page-description">
            Course creation and publishing access for Teachers and Independent Course Creators.
            Authorize or revoke access on a user’s page. Entitlements are authorization records, not
            payments.
          </p>
        </div>
      </div>
      <div className="toolbar">
        <label htmlFor="ent-status" className="sr-only">
          Filter by entitlement status
        </label>
        <select
          id="ent-status"
          className="select"
          value={status}
          onChange={(e) => {
            setCursors([]);
            setStatus(e.target.value as EntitlementStatus | '');
          }}
        >
          <option value="">All statuses</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s.charAt(0) + s.slice(1).toLowerCase()}
            </option>
          ))}
        </select>
      </div>
      {list.status === 'loading' && <LoadingState label="Loading entitlements…" />}
      {list.status === 'error' && (
        <ErrorState
          title="Entitlements could not be loaded"
          message={errorMessage(list.error)}
          action={
            <button type="button" className="btn btn-secondary" onClick={list.reload}>
              Try again
            </button>
          }
        />
      )}
      {list.status === 'ok' &&
        (list.data.data.length === 0 ? (
          <EmptyState
            icon="shield"
            title="No entitlements"
            message="Authorize course creation from a Teacher’s or Course Creator’s user page."
          />
        ) : (
          <>
            <div className="table-wrap">
              <table className="data-table">
                <caption className="sr-only">Access entitlements</caption>
                <thead>
                  <tr>
                    <th scope="col">User</th>
                    <th scope="col">Status</th>
                    <th scope="col">Permissions</th>
                    <th scope="col">Valid</th>
                    <th scope="col">Source</th>
                    <th scope="col">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.data.map((e: Entitlement) => (
                    <tr key={e.id}>
                      <td className="strong">{e.user?.displayName ?? 'Unknown user'}</td>
                      <td>
                        <EntitlementBadge state={e.effectiveStatus} />
                      </td>
                      <td>{e.canPublishCourse ? 'Create, publish' : 'Create'}</td>
                      <td>
                        {formatDateTime(e.validFrom)}
                        {e.expiresAt ? ` – ${formatDateTime(e.expiresAt)}` : ' – no expiry'}
                      </td>
                      <td>
                        {e.source === 'DEVELOPMENT_FIXTURE' ? 'Development fixture' : 'Admin'}
                      </td>
                      <td>
                        {e.user && (
                          <Link
                            to={`/admin/users/${e.user.id}`}
                            aria-label={`Manage ${e.user.displayName}`}
                          >
                            Manage
                          </Link>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <nav className="pager" aria-label="Pagination">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={cursors.length === 0}
                onClick={() => setCursors((c) => c.slice(0, -1))}
              >
                Previous
              </button>
              <span className="muted">Page {cursors.length + 1}</span>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={!list.data.page.nextCursor}
                onClick={() => {
                  const next = list.data.page.nextCursor;
                  if (next) setCursors((c) => [...c, next]);
                }}
              >
                Next
              </button>
            </nav>
          </>
        ))}
    </>
  );
}

type Cell = 'allowed' | 'restricted' | string;

/**
 * Role permission matrix — Figma Admin "Access Control" (347:1832). A read-only description of
 * the backend policies (modules/access/domain/policies.ts), not data.
 */
const MATRIX: Array<{ capability: string; detail: string; cells: [Cell, Cell, Cell, Cell] }> = [
  {
    capability: 'Manage platform users',
    detail: 'Activate and deactivate accounts',
    cells: ['allowed', 'restricted', 'restricted', 'restricted'],
  },
  {
    capability: 'Assign platform roles',
    detail: 'Change which portal a person uses',
    cells: ['allowed', 'restricted', 'restricted', 'restricted'],
  },
  {
    capability: 'Authorize course creation access',
    detail: 'Teacher and Independent Course Creator entitlements',
    cells: ['allowed', 'restricted', 'restricted', 'restricted'],
  },
  {
    capability: 'View administrative activity logs',
    detail: 'Audit account, role, entitlement and permission changes',
    cells: ['allowed', 'restricted', 'restricted', 'restricted'],
  },
  {
    capability: 'Create training courses',
    detail: 'Requires an active entitlement',
    cells: ['restricted', 'Own courses', 'Own courses', 'restricted'],
  },
  {
    capability: 'Publish courses',
    detail: 'Requires an entitlement that includes publishing',
    cells: ['restricted', 'Own courses', 'Own courses', 'restricted'],
  },
  {
    capability: 'Grant course-specific creator access',
    detail: 'Share a course or selected modules with a Course Creator',
    cells: ['restricted', 'Own courses', 'restricted', 'restricted'],
  },
  {
    capability: 'Review delegated content',
    detail: 'Approve or request changes',
    cells: ['restricted', 'Own courses', 'restricted', 'restricted'],
  },
  {
    capability: 'Create assigned training content',
    detail: 'Videos and quizzes for a course',
    cells: ['restricted', 'Own courses', 'Assigned or own', 'restricted'],
  },
  {
    capability: 'Assign learners to courses',
    detail: 'Published courses only',
    cells: ['restricted', 'Own courses', 'Own courses', 'restricted'],
  },
  {
    capability: 'View learner progress and results',
    detail: 'Never for delegated content work',
    cells: ['restricted', 'Own courses', 'Own courses', 'Own progress'],
  },
  {
    capability: 'Complete assigned training',
    detail: 'Watch videos and take assessments',
    cells: ['restricted', 'restricted', 'restricted', 'allowed'],
  },
];

function MatrixCell({ value }: { value: Cell }) {
  if (value === 'allowed') {
    return (
      <span className="matrix-allowed" aria-label="Allowed" role="img">
        <Icon name="check" size={14} />
      </span>
    );
  }
  if (value === 'restricted') {
    return (
      <span className="matrix-restricted" aria-label="Restricted" role="img">
        <Icon name="x" size={14} />
      </span>
    );
  }
  return <span className="matrix-scoped">{value}</span>;
}

export function AccessControlPage() {
  return (
    <>
      <div className="page-header">
        <div>
          <h2 className="page-title">Role permissions matrix</h2>
          <p className="muted page-description">
            Read-only overview of what each role can do, as enforced by the EduComply server. “Own”
            and “assigned” are checked on every request; Course Creators’ independent and delegated
            access are separate.
          </p>
        </div>
      </div>
      <Card>
        <div className="table-wrap">
          <table className="data-table">
            <caption className="sr-only">Role permissions</caption>
            <thead>
              <tr>
                <th scope="col">Capability</th>
                {['Admin', 'Teacher', 'Course Creator', 'Learner'].map((r) => (
                  <th key={r} scope="col" className="matrix-cell">
                    {r}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {MATRIX.map((row) => (
                <tr key={row.capability}>
                  <th scope="row">
                    <span className="strong">{row.capability}</span>
                    <br />
                    <span className="muted">{row.detail}</span>
                  </th>
                  {row.cells.map((c, i) => (
                    <td key={i} className="matrix-cell">
                      <MatrixCell value={c} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}

/** Payment management is out of scope for Phases 1–2 (clearly identified placeholder). */
export function PaymentsPage() {
  return (
    <>
      <div className="page-header">
        <div>
          <h2 className="page-title">Payments</h2>
          <p className="muted page-description">
            Incoming payments from Teachers and Independent Course Creators.
          </p>
        </div>
      </div>
      <Card>
        <EmptyState
          icon="clock"
          title="Payment management is not available yet"
          message="No payments are processed or recorded by EduComply at the moment."
        />
      </Card>
      <FutureFeature sprint={7}>
        Payment plans, verification, receipts and refunds will activate access entitlements through
        the same audited activation step Admins use today. Until then, Admins authorize access
        manually under Access Entitlements.
      </FutureFeature>
    </>
  );
}
