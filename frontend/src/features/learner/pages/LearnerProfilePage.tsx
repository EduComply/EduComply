import { Link } from 'react-router-dom';
import { Icon } from '@/components/icons';
import { useResource } from '@/features/admin/useResource';
import { formatDate, formatDateTime, initials } from '@/lib/format';
import { Panel, Pill } from '../components';
import { countByStatus, getMyCourses } from '../learnerApi';
import { useUser } from '../useUser';

function Field({
  label,
  value,
  locked,
}: {
  label: string;
  value: string | null;
  locked?: boolean;
}) {
  return (
    <div className="lp-field">
      <dt className="lp-field-label">{label}</dt>
      <dd className={`lp-field-value ${locked ? 'is-locked' : ''} ${value ? '' : 'is-empty'}`}>
        <span>{value ?? 'Not provided by your institution'}</span>
        {locked && <Icon name="lock" size={14} title="Managed by your institution" />}
      </dd>
    </div>
  );
}

/** Figma 253:385 "Learner / Profile" — real data from GET /me and GET /me/courses. */
export function LearnerProfilePage() {
  const user = useUser();
  const courses = useResource('my-courses', (signal) => getMyCourses(signal));
  const counts = countByStatus(courses.status === 'ok' ? courses.data.data : []);
  const loaded = courses.status === 'ok';
  const userType = user.userType.charAt(0) + user.userType.slice(1).toLowerCase();
  const group = user.department ?? userType;

  return (
    <div className="lp-profile-layout">
      <section className="lp-panel lp-profile-card" aria-labelledby="profile-name">
        <span className="lp-avatar-xl" aria-hidden="true">
          {initials(user.displayName)}
        </span>
        <h2 id="profile-name" className="lp-profile-name">
          {user.displayName}
        </h2>
        <p className="lp-profile-role">Learner · {group}</p>
        <Pill tone={user.isActive ? 'green' : 'grey'}>
          {user.isActive ? 'Active learner' : 'Inactive account'}
        </Pill>
        <dl className="lp-profile-stats">
          <div>
            <dt>Assigned courses</dt>
            <dd>{loaded ? counts.total : '…'}</dd>
          </div>
          <div>
            <dt>Courses completed</dt>
            <dd>{loaded ? counts.completed : '…'}</dd>
          </div>
          <div>
            <dt>Last sign-in</dt>
            <dd>{user.lastLoginAt ? formatDateTime(user.lastLoginAt) : '—'}</dd>
          </div>
          <div>
            <dt>Enrolled since</dt>
            <dd>{formatDate(user.createdAt)}</dd>
          </div>
        </dl>
      </section>

      <div className="lp-stack">
        <Panel
          title="Personal details"
          subtitle="Contact your training coordinator to change your institution details or ID"
          labelId="details-title"
          actions={
            <button
              type="button"
              className="lp-btn lp-btn-primary"
              disabled
              aria-describedby="profile-source"
            >
              <Icon name="pencil" size={14} />
              Edit Profile
            </button>
          }
        >
          <p id="profile-source" className="sr-only">
            These details come from your institutional account and cannot be edited in EduComply.
          </p>
          <dl className="lp-field-grid">
            <Field label="Full name" value={user.displayName} />
            <Field label="Email" value={user.email} />
            <Field label="User type" value={userType} />
            <Field label="Department" value={user.department} />
            <Field label="Institution ID" value={user.institutionalId} locked />
            <Field label="Account status" value={user.isActive ? 'Active' : 'Inactive'} locked />
          </dl>
        </Panel>

        <Panel title="Sign-in & security" labelId="security-title">
          <ul className="lp-security-list">
            <li>
              <span className="lp-round-icon">
                <Icon name="lock" size={16} />
              </span>
              <div>
                <p className="lp-row-title">Password</p>
                <p className="lp-row-detail">Managed by your institution’s sign-in service</p>
              </div>
              <Link to="/learner/settings" className="lp-row-link">
                Manage in Settings
              </Link>
            </li>
            <li>
              <span className="lp-round-icon">
                <Icon name="mail" size={16} />
              </span>
              <div>
                <p className="lp-row-title">Sign-in email</p>
                <p className="lp-row-detail">{user.email}</p>
              </div>
            </li>
          </ul>
        </Panel>
      </div>
    </div>
  );
}
