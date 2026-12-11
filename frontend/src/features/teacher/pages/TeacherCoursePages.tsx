import { Link } from 'react-router-dom';
import { Card, EmptyState, ErrorState, LoadingState } from '@/components/ui';
import { Icon } from '@/components/icons';
import {
  getGrantedByMe,
  listOwnedCourses,
  PERMISSION_LABELS,
  revokePermission,
  type CreatorPermission,
} from '@/features/access/accessApi';
import { PermissionChips, ReasonDialog } from '@/features/access/components';
import { errorMessage, useResource } from '@/features/admin/useResource';
import { OwnedCourseDetailPage, OwnedCoursesPage } from '@/features/shared/OwnedCoursePages';
import { useAuth } from '@/auth/authContext';
import { useState } from 'react';
import { AssessmentSettingsSection } from '../AssessmentSettingsSection';
import { LessonQuizLinks } from '@/features/quizzes/LessonQuizLinks';
import { LessonCheckpointLinks } from '@/features/checkpoints/LessonCheckpointLinks';
import { initials } from '@/lib/format';
import { DelegationSection, GrantDialog } from '../DelegationSection';

/** Figma 319:589 "My Courses". */
export function TeacherCoursesPage() {
  return (
    <OwnedCoursesPage
      basePath="/teacher/courses"
      title="My courses"
      description="Courses you own. Only you (and Course Creators you authorize) can work on them."
      noAccessText="An administrator must authorize course creation for your account."
    />
  );
}

/** Figma 319:1126 "Course Details", 321:204 final assessment and 322:526 permissions. */
export function TeacherCourseDetailPage() {
  return (
    <OwnedCourseDetailPage
      backPath="/teacher/courses"
      backLabel="My courses"
      extra={(course, version) => (
        <>
          <LessonQuizLinks coursePath="/teacher/courses" course={course} version={version} />
          <LessonCheckpointLinks coursePath="/teacher/courses" course={course} version={version} />
          <AssessmentSettingsSection course={course} version={version} />
          <DelegationSection course={course} version={version} />
        </>
      )}
    />
  );
}

/** Short scope text for a grant: "Entire course" or "Module 2" / "Modules 1, 3". */
function scopeLabel(p: CreatorPermission): string {
  if (p.scopeType === 'ENTIRE_COURSE') return 'Entire course';
  const numbers = [...p.modules].sort((a, b) => a.sequenceOrder - b.sequenceOrder);
  return `${numbers.length === 1 ? 'Module' : 'Modules'} ${numbers
    .map((m) => m.sequenceOrder)
    .join(', ')}`;
}

/**
 * Figma 322:225 "Course Creators": every active grant on the Teacher's courses, as a table,
 * with a page-level "Grant Creator Access" (review F-16). There is no activity log for
 * Course Creators yet, so "Last activity" shows "–" rather than an invented value.
 */
export function CourseCreatorsPage() {
  const { state } = useAuth();
  const me = state.status === 'authenticated' ? state.user : null;
  const [rev, setRev] = useState(0);
  const [granting, setGranting] = useState(false);
  const [revoking, setRevoking] = useState<CreatorPermission | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const grants = useResource(`granted-by-me|${rev}`, (signal) => getGrantedByMe(signal));
  const owned = useResource('owned-courses|grantable', (signal) =>
    listOwnedCourses({ limit: 100 }, signal),
  );
  const grantable =
    owned.status === 'ok'
      ? owned.data.data.filter((c) => c.access.actions.includes('delegation.manage'))
      : [];
  const done = (message: string) => {
    setGranting(false);
    setRevoking(null);
    setNotice(message);
    setRev((r) => r + 1);
  };

  return (
    <>
      <div className="page-header">
        <div>
          <h2 className="page-title">Course Creators</h2>
          <p className="muted page-description">
            Delegate content creation and control exactly what each creator can do.
          </p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={grantable.length === 0}
            aria-describedby={grantable.length === 0 ? 'grant-unavailable' : undefined}
            onClick={() => setGranting(true)}
          >
            Grant Creator Access
          </button>
        </div>
      </div>
      {owned.status === 'ok' && grantable.length === 0 && (
        <p id="grant-unavailable" className="muted">
          {owned.data.data.length === 0
            ? 'Create a course first, then grant Course Creators access to it.'
            : 'Granting needs an active entitlement. You can still revoke access.'}
        </p>
      )}
      {notice && (
        <p role="status" className="alert alert-success">
          {notice}
        </p>
      )}

      {grants.status === 'loading' && <LoadingState label="Loading Course Creators…" />}
      {grants.status === 'error' && (
        <ErrorState
          title="Course Creators could not be loaded"
          message={errorMessage(grants.error)}
        />
      )}
      {grants.status === 'ok' &&
        (grants.data.data.length === 0 ? (
          <EmptyState
            icon="user"
            title="No Course Creators yet"
            message="Choose “Grant Creator Access” to let a Course Creator work on one of your courses."
          />
        ) : (
          <div className="table-wrap">
            <table className="data-table creators-table">
              <caption className="sr-only">Course Creators with access to your courses</caption>
              <thead>
                <tr>
                  <th scope="col">Creator</th>
                  <th scope="col">Assigned courses</th>
                  <th scope="col">Permission status</th>
                  <th scope="col">Last activity</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {grants.data.data.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <div className="person-cell">
                        <span className="avatar avatar-sm" aria-hidden="true">
                          {initials(p.creator?.displayName ?? '?')}
                        </span>
                        <div>
                          <p className="strong">{p.creator?.displayName ?? 'Course Creator'}</p>
                          <p className="muted">{p.creator?.email}</p>
                        </div>
                      </div>
                    </td>
                    <td>
                      <span className="chip">
                        {p.courseTitle ?? 'Course'} · {scopeLabel(p)}
                      </span>
                      <PermissionChips permission={p} />
                    </td>
                    <td>
                      <span className="status-pill status-active">Active</span>
                    </td>
                    <td>
                      <span aria-label="No activity recorded yet">–</span>
                    </td>
                    <td>
                      <div className="row-actions">
                        <Link
                          className="btn-link"
                          to={`/teacher/courses/${p.courseId}`}
                          aria-label={`View permissions of ${p.creator?.displayName ?? 'Course Creator'} on ${p.courseTitle ?? 'the course'}`}
                        >
                          View permissions →
                        </Link>
                        <button
                          type="button"
                          className="btn-link danger"
                          onClick={() => setRevoking(p)}
                        >
                          Revoke access
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}

      <div className="creators-info">
        <div className="privacy-note" role="note">
          <Icon name="shield" />
          <div>
            <p className="strong">What Course Creators can’t see</p>
            <p>
              Creators only see the course content you share with them. They never see learner
              names, progress, quiz marks or assessment results.
            </p>
          </div>
        </div>
        <Card title="Permission levels">
          <ul className="check-list">
            {PERMISSION_LABELS.map((l) => (
              <li key={l.key}>
                <Icon name="check" size={16} /> {l.label}
              </li>
            ))}
          </ul>
        </Card>
      </div>

      {granting && me && (
        <GrantDialog
          course={null}
          version={null}
          courses={grantable}
          existing={null}
          csrfToken={me.csrfToken}
          onCancel={() => setGranting(false)}
          onSaved={(p) =>
            done(`Access granted to ${p.creator?.displayName ?? 'the Course Creator'}.`)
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
            <strong>{revoking.courseTitle}</strong>?
          </p>
        </ReasonDialog>
      )}
    </>
  );
}
