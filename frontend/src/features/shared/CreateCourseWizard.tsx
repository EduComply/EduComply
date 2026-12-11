import type { ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Card, EmptyState, ErrorState, LoadingState } from '@/components/ui';
import { Icon } from '@/components/icons';
import { getCourse, getCourseVersion, type Course } from '@/features/access/accessApi';
import { CourseStatusBadge, CreateCourseForm } from '@/features/access/components';
import { errorMessage, useResource } from '@/features/admin/useResource';
import { AddModuleForm } from './OwnedCoursePages';

/**
 * "Create Course" wizard (Figma 320:125 … 321:578), shared by Teachers and Independent Course
 * Creators. Step 1 creates the draft course; step 2 adds its modules. Training content (video
 * lessons, quizzes, checkpoints), the final assessment and publishing are not in the API yet,
 * so those steps say so instead of showing controls that would do nothing.
 */
const STEPS = [
  'Basic information',
  'Course structure',
  'Training content',
  'Final assessment',
  'Review & publish',
] as const;

function Stepper({ current }: { current: number }) {
  return (
    <ol className="wizard-steps" aria-label="Create course steps">
      {STEPS.map((label, i) => {
        const step = i + 1;
        const state = step < current ? 'done' : step === current ? 'current' : 'todo';
        return (
          <li
            key={label}
            className={`wizard-step is-${state}`}
            aria-current={state === 'current' ? 'step' : undefined}
          >
            <span className="wizard-dot" aria-hidden="true">
              {state === 'done' ? <Icon name="check" size={14} /> : step}
            </span>
            <span>
              <span className="wizard-step-number">Step {step}</span>
              <span className="wizard-step-label">{label}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function WizardHeader({ title }: { title: string }) {
  return (
    <div className="page-header">
      <div>
        <p className="muted breadcrumb">My courses / Create course</p>
        <h2 className="page-title">{title}</h2>
      </div>
    </div>
  );
}

/** Step 1 — `{basePath}/new`: creates the course, then continues with its structure. */
export function CreateCourseStart({ basePath }: { basePath: string }) {
  const navigate = useNavigate();
  return (
    <>
      <WizardHeader title="Create new course" />
      <Stepper current={1} />
      <div className="wizard-layout">
        <Card title="Basic information">
          <CreateCourseForm
            submitLabel="Next: Course structure"
            onCreated={(course) => navigate(`${basePath}/${course.id}/setup/2`)}
            footer={
              <Link className="btn btn-secondary" to={basePath}>
                Cancel
              </Link>
            }
          />
        </Card>
        <aside className="wizard-aside">
          <div className="info-panel">
            <Icon name="info" size={18} />
            <div>
              <p className="strong">You can build this course yourself</p>
              <p>
                Add modules in the next step. Teachers can also delegate parts to a Course Creator
                later from Course Creators.
              </p>
            </div>
          </div>
        </aside>
      </div>
    </>
  );
}

/** Steps 2–5 — `{basePath}/:courseId/setup/:step` for a course that already exists. */
export function CreateCourseSteps({ basePath }: { basePath: string }) {
  const { courseId = '', step: stepParam = '2' } = useParams();
  const step = Math.min(5, Math.max(2, Number.parseInt(stepParam, 10) || 2));
  const course = useResource(`wizard-course|${courseId}`, (signal) => getCourse(courseId, signal));

  if (course.status === 'loading') return <LoadingState label="Loading course…" />;
  if (course.status === 'error') {
    return <ErrorState title="Course could not be loaded" message={errorMessage(course.error)} />;
  }
  const c = course.data;
  const go = (n: number) => `${basePath}/${c.id}/setup/${n}`;
  const details = `${basePath}/${c.id}`;
  return (
    <>
      <WizardHeader title={c.title} />
      <Stepper current={step} />
      <StepBody key={step} step={step} course={c} detailsPath={details} />
      <div className="wizard-footer">
        <Link className="btn btn-secondary" to={step === 2 ? details : go(step - 1)}>
          Back
        </Link>
        <div className="wizard-actions">
          <Link className="btn btn-secondary" to={details}>
            Save as draft
          </Link>
          {step < 5 && (
            <Link className="btn btn-primary" to={go(step + 1)}>
              Next: {STEPS[step]}
            </Link>
          )}
        </div>
      </div>
    </>
  );
}

function StepBody({
  step,
  course,
  detailsPath,
}: {
  step: number;
  course: Course;
  detailsPath: string;
}) {
  const versionId = course.draftVersionId;
  const version = useResource(`wizard-version|${course.id}|${versionId}|${step}`, (signal) =>
    versionId ? getCourseVersion(course.id, versionId, signal) : Promise.resolve(null),
  );
  const modules = version.status === 'ok' ? (version.data?.modules ?? []) : [];

  if (step === 2) {
    return (
      <div className="wizard-layout">
        <Card title="Modules">
          {version.status === 'loading' && <LoadingState label="Loading modules…" />}
          {version.status === 'error' && (
            <p className="alert alert-error">{errorMessage(version.error)}</p>
          )}
          {version.status === 'ok' && (
            <>
              {modules.length === 0 ? (
                <p className="muted">No modules yet. Add the first one below.</p>
              ) : (
                <ol className="module-list" aria-label="Modules">
                  {modules.map((m) => (
                    <li key={m.id}>
                      <span>
                        <span className="module-order" aria-hidden="true">
                          {m.sequenceOrder}
                        </span>
                        {m.title}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
              {versionId && course.access.actions.includes('module.create') ? (
                <AddModuleForm
                  courseId={course.id}
                  versionId={versionId}
                  onAdded={version.reload}
                />
              ) : (
                <p className="muted">Adding modules needs an active entitlement and a draft.</p>
              )}
            </>
          )}
        </Card>
        <aside className="wizard-aside">
          <Card title="Structure summary">
            <p className="summary-figure">
              {modules.length} {modules.length === 1 ? 'module' : 'modules'}
            </p>
            <p className="muted">
              Each lesson is a training video; lessons are added in Training content.
            </p>
            <CheckLine ok={modules.length > 0}>Every course needs at least one module</CheckLine>
          </Card>
        </aside>
      </div>
    );
  }

  if (step === 3 || step === 4) {
    return (
      <Card>
        <EmptyState
          icon={step === 3 ? 'play' : 'clipboard'}
          title={
            step === 3
              ? 'Training content is not available yet'
              : 'Final assessment is not available yet'
          }
          message={
            step === 3
              ? 'Video lessons, pre/post-video quizzes and checkpoints are added here once the video lesson service is live. Your course and its modules are saved.'
              : 'The final assessment is set up from the question banks once they are live. Your course and its modules are saved.'
          }
        />
      </Card>
    );
  }

  // Step 5 — review.
  return (
    <div className="wizard-layout">
      <Card title="Review your course">
        <p className="muted">
          Check everything before publishing. Learners only see published courses.
        </p>
        <ul className="review-list">
          <ReviewRow
            title="Basic information"
            detail={`${course.title} · ${course.courseCode}`}
            ok
            to={detailsPath}
          />
          <ReviewRow
            title="Course structure"
            detail={
              version.status === 'ok'
                ? `${modules.length} ${modules.length === 1 ? 'module' : 'modules'}`
                : 'Loading…'
            }
            ok={modules.length > 0}
            to={`${detailsPath}/setup/2`}
          />
          <ReviewRow title="Training content" detail="Not available yet" ok={false} />
          <ReviewRow title="Final assessment" detail="Not available yet" ok={false} />
        </ul>
        <p className="field-label">Publishing checks</p>
        <CheckLine ok={modules.length > 0}>At least one module</CheckLine>
        <CheckLine ok={false}>
          Every lesson has a video (video lessons are not available yet)
        </CheckLine>
      </Card>
      <aside className="wizard-aside">
        <Card title="Ready to publish?">
          <p className="muted">
            Publishing makes the course available to assign. Current status:{' '}
            <CourseStatusBadge status={course.status} />
          </p>
          <button
            type="button"
            className="btn btn-primary btn-block"
            disabled
            aria-describedby="publish-unavailable"
          >
            Publish course
          </button>
          <p id="publish-unavailable" className="muted">
            Publishing is not available yet. Your course is saved as a draft.
          </p>
        </Card>
      </aside>
    </div>
  );
}

function CheckLine({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <p className={`check-line ${ok ? 'is-ok' : 'is-warn'}`}>
      <Icon name={ok ? 'check' : 'info'} size={16} />
      <span className="sr-only">{ok ? 'Done:' : 'To do:'}</span> {children}
    </p>
  );
}

function ReviewRow({
  title,
  detail,
  ok,
  to,
}: {
  title: string;
  detail: string;
  ok: boolean;
  to?: string;
}) {
  return (
    <li className="review-row">
      <span className={`review-mark ${ok ? 'is-ok' : 'is-todo'}`} aria-hidden="true">
        <Icon name={ok ? 'check' : 'clock'} size={14} />
      </span>
      <div>
        <p className="strong">{title}</p>
        <p className="muted">
          <span className="sr-only">{ok ? 'Complete: ' : 'Not complete: '}</span>
          {detail}
        </p>
      </div>
      {to && (
        <Link className="btn-link" to={to} aria-label={`Edit ${title.toLowerCase()}`}>
          Edit
        </Link>
      )}
    </li>
  );
}
