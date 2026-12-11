import { useId, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '@/auth/authContext';
import { Card, EmptyState, ErrorState, LoadingState } from '@/components/ui';
import { Icon } from '@/components/icons';
import { errorMessage, useResource } from '@/features/admin/useResource';
import { ApiError } from '@/lib/api';
import {
  getLessonQuizzes,
  getQuizPreview,
  listBankQuestions,
  listQuestionBanks,
  MAX_QUIZ_QUESTIONS,
  QUESTION_TYPE_LABEL,
  saveQuiz,
  type BankQuestion,
  type LearnerQuestion,
  type LessonQuizzes,
  type QuizItem,
  type QuizKind,
} from './quizApi';

/** A question chosen for a quiz in the editor (saved or not yet saved). */
interface Chosen {
  questionId: string;
  prompt: string;
  type: QuizItem['content']['type'];
  retired: boolean;
}

const KIND_TEXT: Record<QuizKind, { tab: string; help: string }> = {
  PRE: {
    tab: 'Pre-video quiz',
    help: 'Shown before the video. Any score lets the learner continue.',
  },
  POST: {
    tab: 'Post-video quiz',
    help: 'Shown after the video and compared with the pre-video quiz.',
  },
};

const toChosen = (items: QuizItem[]): Chosen[] =>
  items.map((i) => ({
    questionId: i.questionId,
    prompt: i.content.prompt,
    type: i.content.type,
    retired: i.retired,
  }));

/**
 * "Quizzes" for a video lesson (Figma Creator "Video & Quiz Editor" 361:112 and previews
 * 361:653 / 361:1430; Teacher "Assessment Preview" 331:790): choose questions from the course's
 * question banks for the PRE and POST quiz, order them, save, and preview them as a learner.
 * Route: `{coursePath}/:courseId/lessons/:videoId/quizzes`.
 */
export function LessonQuizEditorPage({ coursePath }: { coursePath: string }) {
  const { courseId = '', videoId = '' } = useParams();
  const { state } = useAuth();
  const me = state.status === 'authenticated' ? state.user : null;
  const [rev, setRev] = useState(0);
  const quizzes = useResource(`lesson-quizzes|${videoId}|${rev}`, (signal) =>
    getLessonQuizzes(videoId, signal),
  );
  const [kind, setKind] = useState<QuizKind>('PRE');
  // Unsaved edits belong to the server data they started from; new data (after a save)
  // starts a fresh draft, without copying state in an effect.
  const [edits, setEdits] = useState<{
    base: LessonQuizzes;
    value: Record<QuizKind, Chosen[]>;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const tabsId = useId();

  const loaded = quizzes.status === 'ok' ? quizzes.data : null;
  const draft = loaded
    ? edits && edits.base === loaded
      ? edits.value
      : { PRE: toChosen(loaded.pre), POST: toChosen(loaded.post) }
    : null;

  const back = (
    <Link className="back-link" to={`${coursePath}/${courseId}`}>
      <Icon name="arrowLeft" size={16} /> Back to course
    </Link>
  );
  if (quizzes.status === 'error') {
    const hidden = quizzes.error instanceof ApiError && quizzes.error.status === 404;
    return (
      <>
        {back}
        {hidden ? (
          <EmptyState
            title="Lesson not found"
            message="The lesson does not exist or you do not have access to it."
          />
        ) : (
          <ErrorState title="Quizzes could not be loaded" message={errorMessage(quizzes.error)} />
        )}
      </>
    );
  }

  if (quizzes.status === 'loading' || !draft) {
    return <LoadingState label="Loading quizzes…" />;
  }
  const saved = quizzes.data;
  const chosen = draft[kind];
  const savedIds = (kind === 'PRE' ? saved.pre : saved.post).map((i) => i.questionId);
  const dirty = chosen.map((c) => c.questionId).join() !== savedIds.join();
  const setChosen = (next: Chosen[]) => {
    setNotice(null);
    setError(null);
    setEdits({ base: saved, value: { ...draft, [kind]: next } });
  };
  const move = (i: number, delta: number) => {
    const next = [...chosen];
    const [item] = next.splice(i, 1);
    next.splice(i + delta, 0, item!);
    setChosen(next);
  };

  const save = async () => {
    if (!me) return;
    setSaving(true);
    setError(null);
    try {
      await saveQuiz(
        videoId,
        kind,
        chosen.map((c) => c.questionId),
        me.csrfToken,
      );
      setNotice(`${KIND_TEXT[kind].tab} saved.`);
      setRev((r) => r + 1);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      {back}
      <div className="page-header">
        <div>
          <h2 className="page-title">Quizzes</h2>
          <p className="muted page-description">
            Choose questions from this course’s question banks for the quizzes before and after the
            video.
          </p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn btn-secondary"
            aria-pressed={previewing}
            onClick={() => setPreviewing((p) => !p)}
          >
            {previewing ? 'Back to editing' : 'Preview as learner'}
          </button>
        </div>
      </div>

      {previewing ? (
        <QuizPreviewPanel videoId={videoId} rev={rev} />
      ) : (
        <>
          <div className="tabs" role="tablist" aria-label="Quiz">
            {(['PRE', 'POST'] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="tab"
                className={`tab ${kind === k ? 'active' : ''}`}
                id={`${tabsId}-${k}`}
                aria-selected={kind === k}
                aria-controls={`${tabsId}-panel`}
                onClick={() => setKind(k)}
              >
                {KIND_TEXT[k].tab} <span className="quiz-count">{draft[k].length}</span>
              </button>
            ))}
          </div>
          <div
            id={`${tabsId}-panel`}
            role="tabpanel"
            aria-labelledby={`${tabsId}-${kind}`}
            className="quiz-layout"
          >
            <Card title={KIND_TEXT[kind].tab}>
              <p className="muted quiz-subtitle">{KIND_TEXT[kind].help}</p>
              {chosen.length === 0 ? (
                <p className="muted">No questions yet. Add some from a question bank.</p>
              ) : (
                <ol className="quiz-list" aria-label={`${KIND_TEXT[kind].tab} questions`}>
                  {chosen.map((c, i) => (
                    <li key={c.questionId} className="quiz-item">
                      <span className="module-order" aria-hidden="true">
                        {i + 1}
                      </span>
                      <div className="quiz-item-text">
                        <p>{c.prompt}</p>
                        <p className="muted">
                          {QUESTION_TYPE_LABEL[c.type]}
                          {c.retired && ' · retired in the bank'}
                        </p>
                      </div>
                      <div className="row-actions">
                        <button
                          type="button"
                          className="btn-link"
                          disabled={i === 0}
                          aria-label={`Move question ${i + 1} up`}
                          onClick={() => move(i, -1)}
                        >
                          Up
                        </button>
                        <button
                          type="button"
                          className="btn-link"
                          disabled={i === chosen.length - 1}
                          aria-label={`Move question ${i + 1} down`}
                          onClick={() => move(i, 1)}
                        >
                          Down
                        </button>
                        <button
                          type="button"
                          className="btn-link danger"
                          aria-label={`Remove question ${i + 1}`}
                          onClick={() => setChosen(chosen.filter((_, j) => j !== i))}
                        >
                          Remove
                        </button>
                      </div>
                    </li>
                  ))}
                </ol>
              )}
              {notice && (
                <p role="status" className="alert alert-success">
                  {notice}
                </p>
              )}
              {error && (
                <p role="alert" className="alert alert-error">
                  {error}
                </p>
              )}
              <div className="quiz-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!dirty || saving}
                  onClick={() => void save()}
                >
                  {saving ? 'Saving…' : `Save ${KIND_TEXT[kind].tab.toLowerCase()}`}
                </button>
                {dirty && <span className="muted">Unsaved changes</span>}
              </div>
            </Card>
            <QuestionPicker
              courseId={courseId}
              chosenIds={chosen.map((c) => c.questionId)}
              full={chosen.length >= MAX_QUIZ_QUESTIONS}
              onAdd={(q) =>
                setChosen([
                  ...chosen,
                  { questionId: q.id, prompt: q.prompt, type: q.type, retired: false },
                ])
              }
            />
          </div>
        </>
      )}
    </>
  );
}

/** Active questions of the course's active banks, to add to the open quiz. */
function QuestionPicker({
  courseId,
  chosenIds,
  full,
  onAdd,
}: {
  courseId: string;
  chosenIds: string[];
  full: boolean;
  onAdd: (q: BankQuestion) => void;
}) {
  const fieldId = useId();
  const banks = useResource(`quiz-banks|${courseId}`, (signal) =>
    listQuestionBanks(courseId, signal),
  );
  const active = banks.status === 'ok' ? banks.data.data.filter((b) => b.status === 'ACTIVE') : [];
  const [bankId, setBankId] = useState('');
  const current = bankId || active[0]?.id || '';
  const questions = useResource(`quiz-bank-questions|${courseId}|${current}`, (signal) =>
    current ? listBankQuestions(courseId, current, signal) : Promise.resolve({ data: [] }),
  );

  return (
    <Card title="Add questions">
      {banks.status === 'loading' && <LoadingState label="Loading question banks…" />}
      {banks.status === 'error' && (
        <p className="alert alert-error">
          {banks.error instanceof ApiError && banks.error.status === 403
            ? 'Your access does not include this course’s question banks.'
            : errorMessage(banks.error)}
        </p>
      )}
      {banks.status === 'ok' &&
        (active.length === 0 ? (
          <p className="muted">This course has no active question bank yet.</p>
        ) : (
          <>
            <label className="field-label" htmlFor={fieldId}>
              Question bank
            </label>
            <select
              id={fieldId}
              className="input"
              value={current}
              onChange={(e) => setBankId(e.target.value)}
            >
              {active.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.questionCount})
                </option>
              ))}
            </select>
            {full && (
              <p className="muted">A quiz can have at most {MAX_QUIZ_QUESTIONS} questions.</p>
            )}
            {questions.status === 'loading' && <LoadingState label="Loading questions…" />}
            {questions.status === 'error' && (
              <p className="alert alert-error">{errorMessage(questions.error)}</p>
            )}
            {questions.status === 'ok' &&
              (questions.data.data.length === 0 ? (
                <p className="muted">No active questions in this bank.</p>
              ) : (
                <ul className="quiz-list" aria-label="Bank questions">
                  {questions.data.data
                    .filter((q) => q.status === 'ACTIVE')
                    .map((q) => {
                      const added = chosenIds.includes(q.id);
                      return (
                        <li key={q.id} className="quiz-item">
                          <div className="quiz-item-text">
                            <p>{q.prompt}</p>
                            <p className="muted">
                              {QUESTION_TYPE_LABEL[q.type]} · {q.difficulty.toLowerCase()}
                              {q.topic && ` · ${q.topic}`}
                            </p>
                          </div>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            disabled={added || full}
                            aria-label={added ? `Added: ${q.prompt}` : `Add: ${q.prompt}`}
                            onClick={() => onAdd(q)}
                          >
                            {added ? 'Added' : 'Add'}
                          </button>
                        </li>
                      );
                    })}
                </ul>
              ))}
          </>
        ))}
    </Card>
  );
}

/** The saved quizzes exactly as a learner would see them (no answer key comes from the API). */
function QuizPreviewPanel({ videoId, rev }: { videoId: string; rev: number }) {
  const preview = useResource(`quiz-preview|${videoId}|${rev}`, (signal) =>
    getQuizPreview(videoId, signal),
  );
  if (preview.status === 'loading') return <LoadingState label="Loading preview…" />;
  if (preview.status === 'error') {
    return <ErrorState title="Preview could not be loaded" message={errorMessage(preview.error)} />;
  }
  return (
    <div className="quiz-layout">
      <PreviewCard title="Pre-video quiz" questions={preview.data.pre} />
      <PreviewCard title="Post-video quiz" questions={preview.data.post} />
    </div>
  );
}

function PreviewCard({ title, questions }: { title: string; questions: LearnerQuestion[] }) {
  return (
    <Card title={title}>
      <p className="muted quiz-subtitle">Saved questions, as learners see them.</p>
      {questions.length === 0 ? (
        <p className="muted">No questions.</p>
      ) : (
        <ol className="preview-questions">
          {questions.map((q, i) => (
            <li key={q.id}>
              <p className="strong">
                {i + 1}. {q.prompt}
              </p>
              <ul className="preview-options">
                {q.options.map((o) => (
                  <li key={o.id}>{o.text}</li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
