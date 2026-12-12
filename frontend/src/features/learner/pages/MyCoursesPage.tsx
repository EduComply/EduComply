import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/auth/authContext';
import { DemoNotice } from '@/components/ui';
import { Icon } from '@/components/icons';
import { errorMessage, useResource } from '@/features/admin/useResource';
import { formatDate } from '@/lib/format';
import { CourseCard, Pill } from '../components';
import { demoCourseCard, realCourseCard } from '../courseView';
import { demoCourses } from '../demoData';
import { countByStatus, getMyCourses, getNotifications, markNotificationRead } from '../learnerApi';

/** Figma 293:2 "New Assignment Banner": the newest unread course-assigned notification. */
function NewAssignmentBanner() {
  const { state } = useAuth();
  const navigate = useNavigate();
  const [dismissed, setDismissed] = useState<string | null>(null);
  const notes = useResource('learner-notifications-unread', (signal) => getNotifications(signal));
  if (notes.status !== 'ok') return null;
  const note = notes.data.data.find(
    (n) => n.type === 'COURSE_ASSIGNED' && !n.readAt && n.id !== dismissed,
  );
  if (!note) return null;

  const open = () => {
    setDismissed(note.id);
    if (state.status === 'authenticated') {
      // Marking read is best-effort: opening the course must not wait for it.
      void markNotificationRead(note.id, state.user.csrfToken).catch(() => undefined);
    }
    if (note.courseId) navigate(`/learner/courses/${note.courseId}`);
  };

  return (
    <div className="lp-assign-banner" role="status">
      <span className="lp-assign-icon">
        <Icon name="bell" size={18} />
      </span>
      <div>
        <p className="lp-assign-title">
          New course assigned: {note.body.replace(/^You have been assigned /, '')}
        </p>
        <p className="lp-assign-detail">Assigned on {formatDate(note.createdAt)}</p>
      </div>
      {note.courseId && (
        <button type="button" className="lp-btn lp-btn-primary lp-btn-sm" onClick={open}>
          Open Course
        </button>
      )}
    </div>
  );
}

/** Figma 246:402 "Learner / My Courses". */
export function MyCoursesPage() {
  const courses = useResource('my-courses', (signal) => getMyCourses(signal));
  const mine = courses.status === 'ok' ? courses.data.data : [];
  const counts = countByStatus(mine);

  return (
    <div className="lp-page">
      <NewAssignmentBanner />

      <section aria-labelledby="assigned-title">
        <div className="lp-section-header">
          <div>
            <h2 id="assigned-title" className="lp-section-title">
              Assigned courses
            </h2>
            <p className="lp-section-subtitle">
              {counts.total === 1
                ? '1 course assigned by your instructors'
                : `${counts.total} courses assigned by your instructors`}
            </p>
          </div>
          {counts.total > 0 && (
            <div className="lp-pill-row" aria-label="Course status summary">
              <Pill tone="blue">{counts.inProgress} in progress</Pill>
              <Pill tone="grey">{counts.notStarted} not started</Pill>
              <Pill tone="green">{counts.completed} completed</Pill>
            </div>
          )}
        </div>
        {courses.status === 'loading' && <p className="muted">Loading your courses…</p>}
        {courses.status === 'error' && (
          <p className="lp-empty" role="alert">
            {errorMessage(courses.error)}{' '}
            <button type="button" className="lp-link-button" onClick={courses.reload}>
              Try again
            </button>
          </p>
        )}
        {courses.status === 'ok' && mine.length === 0 && (
          <p className="lp-empty">
            No courses have been assigned to you yet. When an instructor assigns a course, it
            appears here and you receive a notification.
          </p>
        )}
        {mine.length > 0 && (
          <div className="lp-course-grid">
            {mine.map((c) => (
              <CourseCard key={c.enrolmentId} course={realCourseCard(c)} />
            ))}
          </div>
        )}
        {mine.length > 0 && (
          <p className="lp-footnote">
            Video progress is tracked from Sprint 3, when video playback is released.
          </p>
        )}
      </section>

      <section aria-labelledby="sample-title">
        <div className="lp-section-header">
          <div>
            <h2 id="sample-title" className="lp-section-title">
              Sample courses
            </h2>
            <p className="lp-section-subtitle">
              Explore how training works with the Figma example courses
            </p>
          </div>
        </div>
        <DemoNotice>
          These seven courses, their progress and due dates are samples for trying the video, quiz
          and assessment screens.
        </DemoNotice>
        <div className="lp-course-grid">
          {demoCourses.map((c) => (
            <CourseCard key={c.id} course={demoCourseCard(c)} />
          ))}
        </div>
      </section>
    </div>
  );
}
