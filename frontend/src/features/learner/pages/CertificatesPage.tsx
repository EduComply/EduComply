import { useState } from 'react';
import { DemoNotice } from '@/components/ui';
import { Icon } from '@/components/icons';
import logo from '@/assets/figma/educomply-logo.png';
import { formatDate } from '@/lib/format';
import { Panel, Pill } from '../components';
import {
  certificateHints,
  demoCertificates,
  demoCourses,
  findCourse,
  type DemoCertificate,
} from '../demoData';
import { useUser } from '../useUser';

const day = (iso: string) => formatDate(`${iso}T00:00:00`);

/** Figma "Certificate Preview" artwork, drawn in HTML so it scales and stays accessible. */
function CertificateArt({ cert, learner }: { cert: DemoCertificate; learner: string }) {
  const course = findCourse(cert.courseId);
  return (
    <div className="lp-cert-art" aria-hidden="true">
      <div className="lp-cert-inner">
        <span className="lp-cert-logo">
          <img src={logo} alt="" />
        </span>
        <p className="lp-cert-kicker">Certificate of completion</p>
        <p className="lp-cert-small">This certifies that</p>
        <p className="lp-cert-name">{learner}</p>
        <p className="lp-cert-small">
          has successfully completed all required training videos, checkpoint quizzes and the final
          assessment for
        </p>
        <p className="lp-cert-course">{course?.title}</p>
        <div className="lp-cert-footer">
          <span>
            <strong>{cert.issuedBy}</strong>
            <br />
            System Administrator
          </span>
          <span className="lp-cert-seal">
            <Icon name="award" size={16} />
          </span>
          <span className="lp-cert-right">
            <strong>Completed {day(cert.issuedOn)}</strong>
            <br />
            {cert.number}
          </span>
        </div>
      </div>
    </div>
  );
}

/** Figma 252:1218 "Learner / My Certificates — 2 Certificates". */
export function CertificatesPage() {
  const user = useUser();
  const [viewing, setViewing] = useState<string | null>(null);
  const earned = new Set(demoCertificates.map((c) => c.courseId));
  const pending = demoCourses.filter((c) => !earned.has(c.id));
  const next = pending.find((c) => c.id === 'machine-learning');
  const viewingCert = demoCertificates.find((c) => c.id === viewing);

  return (
    <div className="lp-page">
      <DemoNotice>
        These certificates are samples. Real certificates are issued after the final assessment
        (Sprint 5) and are not compliance records.
      </DemoNotice>

      <section aria-labelledby="earned-title">
        <div className="lp-section-header">
          <div>
            <h2 id="earned-title" className="lp-section-title">
              Earned certificates
            </h2>
            <p className="lp-section-subtitle">
              {demoCertificates.length} certificates · issued only after all training and the final
              assessment are passed
            </p>
          </div>
        </div>
        <div className="lp-course-grid">
          {demoCertificates.map((cert) => {
            const course = findCourse(cert.courseId);
            return (
              <article key={cert.id} className="lp-cert-card" aria-labelledby={`cert-${cert.id}`}>
                <CertificateArt cert={cert} learner={user.displayName} />
                <h3 id={`cert-${cert.id}`} className="lp-course-title">
                  {course?.title}
                </h3>
                <p className="lp-row-detail">
                  {cert.number} · Issued {day(cert.issuedOn)}
                </p>
                <p className="lp-cert-score">Final assessment: {cert.score}%</p>
                <div className="lp-actions lp-actions-split">
                  <button
                    type="button"
                    className="lp-btn lp-btn-outline"
                    aria-label={`View certificate: ${course?.title}`}
                    onClick={() => setViewing(cert.id)}
                  >
                    <Icon name="eye" size={14} />
                    View
                  </button>
                  <button
                    type="button"
                    className="lp-btn lp-btn-primary"
                    disabled
                    title="Certificate downloads arrive in Sprint 5"
                    aria-label={`Download certificate: ${course?.title} (available in Sprint 5)`}
                  >
                    <Icon name="download" size={14} />
                    Download
                  </button>
                </div>
              </article>
            );
          })}
          {next && (
            <article className="lp-cert-locked" aria-labelledby="cert-next">
              <span className="lp-round-icon lp-round-lg">
                <Icon name="lock" size={22} />
              </span>
              <h3 id="cert-next" className="lp-course-title">
                {next.title}
              </h3>
              <p className="lp-row-detail">
                Pass ML Assignment 1 after completing all videos and checkpoint quizzes to unlock
                this certificate.
              </p>
              <Pill tone="grey">Locked</Pill>
            </article>
          )}
        </div>
      </section>

      {viewingCert && (
        <div className="lp-modal-backdrop" onClick={() => setViewing(null)}>
          <div
            className="lp-modal"
            role="dialog"
            aria-modal="true"
            aria-label={`Certificate preview: ${findCourse(viewingCert.courseId)?.title}`}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.key === 'Escape' && setViewing(null)}
          >
            <CertificateArt cert={viewingCert} learner={user.displayName} />
            <div className="lp-actions lp-actions-end">
              <button
                type="button"
                className="lp-btn lp-btn-outline"
                autoFocus
                onClick={() => setViewing(null)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      <Panel
        title="Certificate availability"
        subtitle="Certificates become available after all training and the final assessment are passed"
        labelId="availability-title"
      >
        <ul className="lp-avail-grid">
          {pending.map((c) => (
            <li key={c.id}>
              <p className="lp-row-title">
                <Icon name="lock" size={14} />
                {c.title}
              </p>
              <p className="lp-row-detail">{certificateHints[c.id] ?? 'Not started'}</p>
              <Pill tone="grey">Locked</Pill>
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}
