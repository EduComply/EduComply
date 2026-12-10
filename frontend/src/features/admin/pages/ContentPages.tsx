import { Card, EmptyState } from '@/components/ui';
import { FutureFeature } from '../components';

/** Monitoring flags — shell only (face-presence monitoring and human review: Sprint 5). */
export function MonitoringPage() {
  return (
    <>
      <div className="page-header">
        <div>
          <h2 className="page-title">Monitoring flags</h2>
          <p className="muted page-description">Face-presence flags awaiting human review.</p>
        </div>
      </div>
      <div className="tabs" role="tablist" aria-label="Flag status">
        <button type="button" role="tab" aria-selected="true" className="tab active">
          Open
        </button>
        <button type="button" role="tab" aria-selected="false" className="tab" disabled>
          Reviewed
        </button>
        <button type="button" role="tab" aria-selected="false" className="tab" disabled>
          Escalated
        </button>
      </div>
      <Card>
        <EmptyState
          icon="shield"
          title="No monitoring flags"
          message="Monitoring is not active yet, so there is nothing to review."
        />
      </Card>
      <FutureFeature sprint={5}>
        The browser will detect face presence locally and send only event summaries (no recordings).
        Flags never fail a learner automatically: an administrator or reviewer records a decision
        and reason, and every review is audited.
      </FutureFeature>
    </>
  );
}

/** Certificates — shell only (signed PDF certificates and QR verification: Sprint 5). */
export function CertificatesPage() {
  return (
    <>
      <div className="page-header">
        <div>
          <h2 className="page-title">Issued certificates</h2>
          <p className="muted page-description">
            Issued certificates, verification and revocation.
          </p>
        </div>
      </div>
      <Card>
        <EmptyState
          icon="check"
          title="No certificates issued"
          message="Certificates are issued automatically when every completion rule is met."
        />
      </Card>
      <FutureFeature sprint={5}>
        Each certificate will carry a unique number, the exact course version and a signed QR
        verification link. Administrators will be able to search, verify and revoke (audited).
      </FutureFeature>
    </>
  );
}

const REPORTS = [
  {
    title: 'Training completion',
    text: 'Completion and overdue status by course, department and learner.',
  },
  { title: 'Assessment results', text: 'Attempts, scores and pass rates per assessment version.' },
  { title: 'Monitoring reviews', text: 'Flags raised, review outcomes and time to review.' },
  { title: 'Audit export', text: 'Security-relevant and administrative actions for a date range.' },
];

/** Reports — shell only; no statistics are shown until real data exists (Sprint 6). */
export function ReportsPage() {
  return (
    <>
      <div className="page-header">
        <div>
          <h2 className="page-title">Compliance reports</h2>
          <p className="muted page-description">Compliance reporting with CSV and PDF export.</p>
        </div>
      </div>
      <FutureFeature sprint={6}>
        Reports are generated from validated progress, graded attempts and reviewed flags. No
        figures are shown until those records exist.
      </FutureFeature>
      <ul className="report-grid">
        {REPORTS.map((r) => (
          <li key={r.title}>
            <Card title={r.title}>
              <p className="muted">{r.text}</p>
              <div className="page-actions" style={{ marginTop: 18 }}>
                <button type="button" className="btn btn-secondary btn-small" disabled>
                  Export CSV
                </button>
                <button type="button" className="btn btn-secondary btn-small" disabled>
                  Export PDF
                </button>
              </div>
            </Card>
          </li>
        ))}
      </ul>
    </>
  );
}
