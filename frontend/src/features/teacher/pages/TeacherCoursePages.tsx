import { Link } from 'react-router-dom';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui';
import {
  getGrantedByMe,
  revokePermission,
  type CreatorPermission,
} from '@/features/access/accessApi';
import { PermissionChips, ReasonDialog, ScopeSummary } from '@/features/access/components';
import { errorMessage, useResource } from '@/features/admin/useResource';
import { OwnedCourseDetailPage, OwnedCoursesPage } from '@/features/shared/OwnedCoursePages';
import { useAuth } from '@/auth/authContext';
import { useState } from 'react';
import { AssessmentSettingsSection } from '../AssessmentSettingsSection';
import { LessonQuizLinks } from '@/features/quizzes/LessonQuizLinks';
import { LessonCheckpointLinks } from '@/features/checkpoints/LessonCheckpointLinks';
import { DelegationSection } from '../DelegationSection';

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

/** Figma 322:225 "Course Creators": active grants across the Teacher's courses. */
export function CourseCreatorsPage() {
  const { state } = useAuth();
  const me = state.status === 'authenticated' ? state.user : null;
  const [rev, setRev] = useState(0);
  const [revoking, setRevoking] = useState<CreatorPermission | null>(null);
  const grants = useResource(`granted-by-me|${rev}`, (signal) => getGrantedByMe(signal));

  return (
    <>
      <div className="page-header">
        <div>
          <h2 className="page-title">Course Creators</h2>
          <p className="muted page-description">
            Course Creators who can currently work on your courses. Grant new access from a course’s
            page.
          </p>
        </div>
      </div>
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
            message="Open one of your courses and choose “Grant access”."
          />
        ) : (
          <div>
            {grants.data.data.map((p) => (
              <article key={p.id} className="permission-item">
                <div>
                  <h4>
                    {p.creator?.displayName} <span className="muted">· {p.creator?.email}</span>
                  </h4>
                  <p>
                    <Link to={`/teacher/courses/${p.courseId}`}>{p.courseTitle}</Link>
                  </p>
                  <ScopeSummary permission={p} />
                  <PermissionChips permission={p} />
                </div>
                <div className="permission-actions">
                  <span className="status-pill status-active">Active</span>
                  <button type="button" className="btn-link danger" onClick={() => setRevoking(p)}>
                    Revoke access
                  </button>
                </div>
              </article>
            ))}
          </div>
        ))}
      {revoking && me && (
        <ReasonDialog
          title="Revoke access"
          confirmLabel="Revoke access"
          onCancel={() => setRevoking(null)}
          onConfirm={async (reason) => {
            await revokePermission(revoking.id, reason, me.csrfToken);
            setRevoking(null);
            setRev((r) => r + 1);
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
