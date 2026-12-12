import { Link, useParams } from 'react-router-dom';
import { DemoNotice, ErrorState, LoadingState } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { errorMessage, useResource } from '@/features/admin/useResource';
import { formatDate } from '@/lib/format';
import { Panel, Pill, ProgressLine } from '../components';
import { statusTone, themeFor } from '../courseView';
import {
  courseStatus,
  findAssessment,
  findCourse,
  statusLabel,
  type DemoCourse,
} from '../demoData';
import { enrolmentLabel, getMyCourses, type MyCourse } from '../learnerApi';

const HOW_IT_WORKS: Array<{ icon: IconName; text: string }> = [
  { icon: 'play', text: 'Watch each video in order' },
  { icon: 'fastForward', text: 'Skipping ahead is disabled; rewinding is allowed' },
  { icon: 'pause', text: 'Videos pause at checkpoints for a short quiz' },
  { icon: 'rotateCcw', text: 'A wrong answer replays that section' },
  { icon: 'unlock', text: 'Final assessment unlocks after all checkpoints' },
  { icon: 'flag', text: 'Pass with 60% to earn your certificate' },
];

function HowItWorks() {
  return (
    <Panel title="How this course works" labelId="how-title">
      <ul className="lp-how-list">
        {HOW_IT_WORKS.map((item) => (
          <li key={item.text}>
            <span className="lp-how-icon">
              <Icon name={item.icon} size={14} />
            </span>
            {item.text}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function BackLink() {
  return (
    <Link className="lp-back" to="/learner/courses">
      <Icon name="arrowLeft" size={14} />
      Back to My Courses
    </Link>
  );
}

function minutesLabel(lengths: string[]): string {
  const total = lengths.reduce((sum, l) => {
    const [m, s] = l.split(':').map(Number);
    return sum + (m ?? 0) * 60 + (s ?? 0);
  }, 0);
  const minutes = Math.round(total / 60);
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
}

/** Figma 247:2 "Learner / Course Details — Machine Learning" (sample course). */
function DemoCourseDetails({ course }: { course: DemoCourse }) {
  const status = statusLabel[courseStatus(course)];
  const next = course.completedLessons < course.lessons.length ? course.completedLessons : null;
  const modules = new Set(course.lessons.map((l) => l.module)).size;
  const checkpointsTotal = course.lessons.reduce((n, l) => n + l.checkpoints, 0);
  const checkpointsDone = course.lessons
    .slice(0, course.completedLessons)
    .reduce((n, l) => n + l.checkpoints, 0);
  const assessment = findAssessment(course.assessmentId);
  const allWatched = course.completedLessons === course.lessons.length;
  const allCheckpoints = checkpointsDone === checkpointsTotal;
  const startLabel =
    next === null ? 'Watch Again' : `Start Video ${String(next + 1).padStart(2, '0')}`;

  return (
    <div className="lp-page">
      <BackLink />
      <DemoNotice>
        This is a sample course. Real course content arrives with video playback (Sprint 3).
      </DemoNotice>

      <section className="lp-panel lp-detail-header" aria-labelledby="course-title">
        <Link
          className={`lp-detail-thumb lp-theme-soft-${course.theme}`}
          to={`/learner/training/${course.id}`}
          aria-label={`Play ${course.title}`}
        >
          <span className="lp-detail-play">
            <Icon name="play" size={22} />
          </span>
        </Link>
        <div className="lp-detail-main">
          <div className="lp-detail-titlebar">
            <h2 id="course-title" className="lp-detail-title">
              {course.title}
            </h2>
            <Pill tone={statusTone(status)}>{status}</Pill>
            <span className="lp-detail-code">{course.code}</span>
            <span className="lp-detail-code">
              <Icon name="user" size={13} />
              {course.instructor}
            </span>
          </div>
          <p className="lp-detail-desc">
            {course.description}
            {assessment && (
              <>
                {' '}
                Watch {course.lessons.length} videos with checkpoint quizzes, then complete{' '}
                {assessment.title}.
              </>
            )}
          </p>
          <dl className="lp-detail-facts">
            <div>
              <dt>Videos</dt>
              <dd>{course.lessons.length}</dd>
            </div>
            <div>
              <dt>Modules</dt>
              <dd>{modules}</dd>
            </div>
            <div>
              <dt>Total duration</dt>
              <dd>{minutesLabel(course.lessons.map((l) => l.length))}</dd>
            </div>
            <div>
              <dt>Checkpoint quizzes</dt>
              <dd>
                {checkpointsDone} of {checkpointsTotal}
              </dd>
            </div>
            <div>
              <dt>{course.completedOn ? 'Completed' : 'Due date'}</dt>
              <dd>{formatDate(`${course.completedOn ?? course.dueDate}T00:00:00`)}</dd>
            </div>
          </dl>
        </div>
        <div className="lp-detail-side">
          <Link className="lp-btn lp-btn-primary" to={`/learner/training/${course.id}`}>
            <Icon name="play" size={14} />
            {startLabel}
          </Link>
          <div className="lp-detail-progress">
            <p>Course progress</p>
            <ProgressLine value={course.progress} label={`${course.title} progress`} />
          </div>
        </div>
      </section>

      <div className="lp-detail-grid">
        <Panel
          title="Training videos"
          subtitle="Watch in order · each video unlocks when the previous one is complete"
          labelId="videos-title"
        >
          <ol className="lp-video-list">
            {course.lessons.map((lesson, i) => {
              const done = i < course.completedLessons;
              const upNext = i === next;
              const no = String(i + 1).padStart(2, '0');
              return (
                <li key={lesson.id} className={done ? 'is-done' : upNext ? 'is-next' : 'is-locked'}>
                  <span className="lp-video-state" aria-hidden="true">
                    <Icon name={done ? 'check' : upNext ? 'play' : 'lock'} size={14} />
                  </span>
                  <div className="lp-video-text">
                    <p className="lp-video-title">
                      {no} · {lesson.title}
                    </p>
                    <p className="lp-video-meta">
                      Module {lesson.module} · {lesson.length} · {lesson.checkpoints} checkpoint
                      {lesson.checkpoints === 1 ? '' : 's'}
                    </p>
                  </div>
                  {done && <Pill tone="green">Completed</Pill>}
                  {upNext && <Pill tone="blue">Up next</Pill>}
                  {!done && !upNext && <Pill tone="grey">Locked</Pill>}
                  {(done || upNext) && (
                    <Link
                      className="lp-video-action"
                      to={`/learner/training/${course.id}`}
                      aria-label={`${done ? 'Watch again' : 'Start'}: ${lesson.title}`}
                    >
                      {done ? 'Watch again' : 'Start'}
                      <Icon name="play" size={10} />
                    </Link>
                  )}
                </li>
              );
            })}
          </ol>
        </Panel>

        <div className="lp-detail-aside">
          {assessment && (
            <Panel
              title={
                <>
                  Final assessment{' '}
                  <Pill tone="grey">
                    {assessment.status === 'PASSED'
                      ? 'Passed'
                      : allWatched && allCheckpoints
                        ? 'Unlocked'
                        : 'Locked'}
                  </Pill>
                </>
              }
              labelId="final-title"
            >
              <p className="lp-final-name">{assessment.title}</p>
              <p className="lp-final-meta">
                {assessment.questions.length} questions · {assessment.minutes} minutes · pass mark{' '}
                {assessment.passMark}%
              </p>
              <ul className="lp-checklist">
                <li className={allWatched ? 'is-done' : ''}>
                  All {course.lessons.length} videos watched ({course.completedLessons} of{' '}
                  {course.lessons.length})
                </li>
                <li className={allCheckpoints ? 'is-done' : ''}>
                  All {checkpointsTotal} checkpoint quizzes passed ({checkpointsDone} of{' '}
                  {checkpointsTotal})
                </li>
                <li className="is-done">
                  Assessment assigned · due {formatDate(`${course.dueDate}T00:00:00`)}
                </li>
              </ul>
              {allWatched && allCheckpoints ? (
                <Link
                  className="lp-btn lp-btn-primary lp-btn-block"
                  to={`/learner/assessments/${assessment.id}`}
                >
                  Start assessment
                </Link>
              ) : (
                <button type="button" className="lp-btn lp-btn-locked lp-btn-block" disabled>
                  <Icon name="lock" size={14} />
                  Locked
                </button>
              )}
            </Panel>
          )}
          <HowItWorks />
        </div>
      </div>
    </div>
  );
}

/** A real assigned course (GET /me/courses); videos arrive with playback in Sprint 3. */
function RealCourseDetails({ course }: { course: MyCourse }) {
  const status = enrolmentLabel(course.status);
  return (
    <div className="lp-page">
      <BackLink />
      <section className="lp-panel lp-detail-header" aria-labelledby="course-title">
        <div className={`lp-detail-thumb lp-theme-soft-${themeFor(course.course.id)}`}>
          <span className="lp-detail-play" aria-hidden="true">
            <Icon name="bookOpen" size={22} />
          </span>
        </div>
        <div className="lp-detail-main">
          <div className="lp-detail-titlebar">
            <h2 id="course-title" className="lp-detail-title">
              {course.course.title}
            </h2>
            <Pill tone={statusTone(status)}>{status}</Pill>
            <span className="lp-detail-code">{course.course.courseCode}</span>
            {course.assignedBy && (
              <span className="lp-detail-code">
                <Icon name="user" size={13} />
                {course.assignedBy.displayName}
              </span>
            )}
          </div>
          {course.course.description && (
            <p className="lp-detail-desc">{course.course.description}</p>
          )}
          <dl className="lp-detail-facts">
            <div>
              <dt>Assigned</dt>
              <dd>{formatDate(course.assignedAt)}</dd>
            </div>
            <div>
              <dt>Course version</dt>
              <dd>v{course.version.versionNumber}</dd>
            </div>
            {course.version.publishedAt && (
              <div>
                <dt>Published</dt>
                <dd>{formatDate(course.version.publishedAt)}</dd>
              </div>
            )}
          </dl>
        </div>
      </section>

      <div className="lp-detail-grid">
        <Panel
          title="Training videos"
          subtitle="Watch in order · each video unlocks when the previous one is complete"
          labelId="videos-title"
        >
          <p className="lp-empty">
            The videos of this course open here when video playback is released (Sprint 3).
          </p>
        </Panel>
        <div className="lp-detail-aside">
          <HowItWorks />
        </div>
      </div>
    </div>
  );
}

/** Figma 247:2 "Course Details": a sample course by slug, otherwise a real assignment. */
export function CourseDetailsPage() {
  const { courseId } = useParams();
  const demo = findCourse(courseId);
  const courses = useResource(`my-courses-${demo ? 'skip' : 'load'}`, (signal) =>
    demo ? Promise.resolve(null) : getMyCourses(signal),
  );
  if (demo) return <DemoCourseDetails course={demo} />;
  if (courses.status === 'loading') return <LoadingState label="Loading course…" />;
  if (courses.status === 'error') {
    return <ErrorState title="Course could not be loaded" message={errorMessage(courses.error)} />;
  }
  const course = courses.data?.data.find((c) => c.course.id === courseId);
  if (!course) {
    return (
      <ErrorState
        title="Course not found"
        message="This course is not assigned to you."
        action={
          <Link className="lp-btn lp-btn-outline" to="/learner/courses">
            Back to My Courses
          </Link>
        }
      />
    );
  }
  return <RealCourseDetails course={course} />;
}
