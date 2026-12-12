import type { CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { DemoNotice } from '@/components/ui';
import { Icon } from '@/components/icons';
import heroImage from '@/assets/figma/learner-hero.jpg';
import { errorMessage, useResource } from '@/features/admin/useResource';
import { firstName } from '@/lib/format';
import { CourseCard, CourseThumb, LearnerStat, ProgressLine } from '../components';
import { realCourseCard } from '../courseView';
import { demoContinue, demoUpNext, findCourse } from '../demoData';
import { countByStatus, getMyCourses } from '../learnerApi';
import { useUser } from '../useUser';

/** Figma 311:118 "Learner / Dashboard — Ready". */
export function DashboardPage() {
  const user = useUser();
  const courses = useResource('my-courses', (signal) => getMyCourses(signal));
  const mine = courses.status === 'ok' ? courses.data.data : [];
  const counts = countByStatus(mine);
  const overall = counts.total === 0 ? 0 : Math.round((counts.completed / counts.total) * 100);

  const resume = findCourse(demoContinue.courseId)!;
  const resumeLesson = resume.lessons[demoContinue.lessonIndex]!;
  const lessonNo = String(demoContinue.lessonIndex + 1).padStart(2, '0');

  return (
    <div className="lp-page">
      <section className="lp-hero" aria-labelledby="welcome-title">
        <div className="lp-hero-text">
          <h2 id="welcome-title" className="lp-chip-teal">
            <Icon name="sparkle" size={13} />
            Welcome back, {firstName(user.displayName)}!
          </h2>
          <p className="lp-hero-title">Your Learning Journey Starts Here</p>
          <p className="lp-hero-lead">
            Explore new skills, achieve your goals, and grow with every lesson.
          </p>
          <div className="lp-actions">
            <Link className="lp-btn lp-btn-primary lp-btn-lg" to={`/learner/training/${resume.id}`}>
              <Icon name="play" size={14} />
              Continue Learning
            </Link>
            <Link className="lp-btn lp-btn-outline lp-btn-lg" to="/learner/courses">
              Explore Courses
            </Link>
          </div>
        </div>
        <div className="lp-hero-art">
          <img src={heroImage} alt="" width={512} height={272} />
          <p className="lp-float-chip lp-float-progress">
            <span
              className="lp-mini-ring"
              style={{ '--pct': `${overall}%` } as CSSProperties}
              aria-hidden="true"
            />
            <span>
              <span className="lp-float-label">Courses completed</span>
              <strong>{overall}% complete</strong>
            </span>
          </p>
        </div>
      </section>

      <div className="lp-stat-grid" aria-label="Your assigned courses">
        <LearnerStat
          icon="bookOpen"
          tone="blue"
          value={counts.inProgress}
          label="Courses in progress"
        />
        <LearnerStat
          icon="check"
          tone="green"
          value={`${counts.completed} of ${counts.total}`}
          label="Courses completed"
        />
        <LearnerStat icon="trending" tone="teal" value={`${overall}%`} label="Overall progress" />
        <LearnerStat
          icon="calendar"
          tone="orange"
          value={counts.notStarted}
          label="Courses not started"
        />
      </div>

      <section className="lp-panel lp-continue" aria-labelledby="continue-title">
        <CourseThumb theme={resume.theme} icon={resume.icon} size="wide" />
        <div className="lp-continue-body">
          <p className="lp-eyebrow">Continue learning</p>
          <h3 id="continue-title" className="lp-continue-title">
            {resume.title}
          </h3>
          <p className="lp-continue-lesson">
            Video {lessonNo} · {resumeLesson.title}
          </p>
          <p className="lp-inline-meta">
            <span>
              <Icon name="clock" size={13} />
              Resume at {demoContinue.resumeAt}
            </span>
            {demoContinue.hasContentNotice && (
              <span>
                <Icon name="flag" size={13} />
                Content notice
              </span>
            )}
          </p>
          <ProgressLine value={resume.progress} label={`${resume.title} progress`} />
          <div className="lp-actions">
            <Link
              className="lp-btn lp-btn-primary"
              to={`/learner/training/${resume.id}`}
              aria-label={`Resume ${resume.title}`}
            >
              <Icon name="play" size={14} />
              Resume Lesson
            </Link>
            <Link className="lp-btn lp-btn-outline" to={`/learner/courses/${resume.id}`}>
              View Course
            </Link>
          </div>
        </div>
        <div className="lp-upnext">
          <h4>Up next</h4>
          <ul>
            {demoUpNext.map((item) => (
              <li key={item.title}>
                <span className="lp-upnext-icon">
                  <Icon name={item.icon} size={16} />
                </span>
                <span>
                  <strong>{item.title}</strong>
                  <span className="lp-upnext-detail">{item.detail}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      </section>
      <DemoNotice>
        The Continue learning panel shows a sample course until video playback and progress tracking
        arrive (Sprint 3). Your name and assigned courses are real.
      </DemoNotice>

      <section aria-labelledby="my-courses-title">
        <div className="lp-section-header">
          <div>
            <h2 id="my-courses-title" className="lp-section-title">
              My Courses
            </h2>
            <p className="lp-section-subtitle">
              Pick up where you left off, or start something new
            </p>
          </div>
          {mine.length > 0 && (
            <Link className="lp-link-arrow" to="/learner/courses">
              View all {mine.length} course{mine.length === 1 ? '' : 's'}
              <Icon name="arrowRight" size={14} />
            </Link>
          )}
        </div>
        {courses.status === 'loading' && <p className="muted">Loading your courses…</p>}
        {courses.status === 'error' && (
          <p className="lp-empty" role="alert">
            {errorMessage(courses.error)}
          </p>
        )}
        {courses.status === 'ok' && mine.length === 0 && (
          <p className="lp-empty">
            No courses have been assigned to you yet. Your instructors assign courses, and they
            appear here and in My Courses.
          </p>
        )}
        {mine.length > 0 && (
          <div className="lp-course-grid">
            {mine.slice(0, 3).map((c) => (
              <CourseCard key={c.enrolmentId} course={realCourseCard(c)} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
