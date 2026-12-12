import { DemoNotice } from '@/components/ui';
import { Icon } from '@/components/icons';
import { LearnerStat, Panel, Pill, ProgressLine } from '../components';
import { statusTone } from '../courseView';
import {
  courseStatus,
  demoCertificates,
  demoCourses,
  demoFinalStates,
  demoMarks,
  findCourse,
  overallProgress,
  statusLabel,
} from '../demoData';

/** Figma 253:2 "Learner / My Progress". */
export function ProgressPage() {
  const completed = demoCourses.filter((c) => courseStatus(c) === 'COMPLETED').length;
  const videosTotal = demoCourses.reduce((n, c) => n + c.lessons.length, 0);
  const videosDone = demoCourses.reduce((n, c) => n + c.completedLessons, 0);
  const byProgress = [...demoCourses].sort((a, b) => b.progress - a.progress);

  return (
    <div className="lp-page">
      <DemoNotice>
        Progress, quiz marks and certificates are sample content until video progress and
        assessments are recorded (Sprints 3–5).
      </DemoNotice>

      <div className="lp-stat-grid">
        <LearnerStat
          icon="trending"
          tone="teal"
          value={`${overallProgress()}%`}
          label="Overall learning progress"
        />
        <LearnerStat
          icon="bookOpen"
          tone="green"
          value={`${completed} of ${demoCourses.length}`}
          label="Courses completed"
        />
        <LearnerStat
          icon="video"
          tone="teal"
          value={`${videosDone} of ${videosTotal}`}
          label={`Videos watched · ${Math.round((videosDone / videosTotal) * 100)}%`}
        />
        <LearnerStat
          icon="award"
          tone="amber"
          value={demoCertificates.length}
          label="Certificates earned"
        />
      </div>

      <div className="lp-progress-grid">
        <Panel
          title="Course progress"
          subtitle="Video completion by course"
          labelId="course-progress"
        >
          <ul className="lp-course-progress">
            {byProgress.map((c) => {
              const status = statusLabel[courseStatus(c)];
              return (
                <li key={c.id}>
                  <span className="lp-row-title">{c.title}</span>
                  <span className="lp-row-detail">
                    {c.completedLessons}/{c.lessons.length}
                  </span>
                  <ProgressLine
                    value={c.progress}
                    label={`${c.title} progress`}
                    tone={status === 'Completed' ? 'green' : 'teal'}
                  />
                  <Pill tone={statusTone(status)}>{status}</Pill>
                </li>
              );
            })}
          </ul>
        </Panel>

        <Panel
          title="Final assessments & certificates"
          subtitle="Results and certificate availability"
          labelId="finals-title"
        >
          <ul className="lp-final-list">
            {Object.entries(demoFinalStates).map(([courseId, state]) => (
              <li key={courseId}>
                <span className={`lp-final-icon ${state.state === 'passed' ? 'is-passed' : ''}`}>
                  <Icon name={state.state === 'passed' ? 'award' : 'lock'} size={16} />
                </span>
                <div>
                  <p className="lp-row-title">{findCourse(courseId)?.title}</p>
                  <p className="lp-row-detail">{state.note}</p>
                </div>
                {state.state === 'passed' ? (
                  <Pill tone="green">Passed · {state.score}%</Pill>
                ) : (
                  <Pill tone="grey">Locked</Pill>
                )}
              </li>
            ))}
          </ul>
        </Panel>
      </div>

      <Panel
        title="Quiz & assessment marks"
        subtitle="Pre-video, embedded checkpoint, post-video and final assessment results"
        labelId="marks-title"
      >
        <div className="lp-table-wrap">
          <table className="lp-table">
            <thead>
              <tr>
                <th scope="col">Course / video</th>
                <th scope="col">Pre-video quiz</th>
                <th scope="col">Embedded checkpoints</th>
                <th scope="col">Post-video quiz</th>
                <th scope="col">Final assessment</th>
              </tr>
            </thead>
            <tbody>
              {demoMarks.map((row) => (
                <tr key={row.label} className={row.live ? 'is-live' : ''}>
                  <th scope="row">{row.label}</th>
                  <td>{row.pre}</td>
                  <td>{row.checkpoints}</td>
                  <td>{row.post}</td>
                  <td className={row.passed ? 'is-pass' : 'is-muted'}>{row.final}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
