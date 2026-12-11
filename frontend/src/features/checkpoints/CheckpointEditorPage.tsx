import { useId, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '@/auth/authContext';
import { Card, EmptyState, ErrorState, LoadingState } from '@/components/ui';
import { Icon } from '@/components/icons';
import { ConfirmDialog } from '@/features/admin/components';
import { errorMessage, useResource } from '@/features/admin/useResource';
import { ApiError } from '@/lib/api';
import {
  createCheckpoint,
  deleteCheckpoint,
  getLesson,
  listCheckpoints,
  listCourseBankQuestions,
  listCourseBanks,
  updateCheckpoint,
  type Checkpoint,
} from './checkpointApi';
import { formatTime, parseTime } from './time';

/**
 * Checkpoints of a video lesson (Figma "Add Checkpoint" 331:661, "Checkpoint Added" toast
 * 331:1231; Creator previews 361:813 / 361:890 / 361:966): a timeline of the video with a
 * marker per checkpoint, and a form to add, move or change them. Each checkpoint asks a
 * question from the course's question banks at a moment of the video; a wrong answer replays
 * from the "replay from" time. Route: `{coursePath}/:courseId/lessons/:videoId/checkpoints`.
 */
export function CheckpointEditorPage({ coursePath }: { coursePath: string }) {
  const { courseId = '', videoId = '' } = useParams();
  const { state } = useAuth();
  const me = state.status === 'authenticated' ? state.user : null;
  const [rev, setRev] = useState(0);
  const lesson = useResource(`cp-lesson|${videoId}`, (signal) => getLesson(videoId, signal));
  const list = useResource(`cp-list|${videoId}|${rev}`, (signal) =>
    listCheckpoints(videoId, signal),
  );
  const [editing, setEditing] = useState<Checkpoint | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Checkpoint | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const done = (message: string) => {
    setEditing(null);
    setDeleting(null);
    setToast(message);
    setRev((r) => r + 1);
  };

  const back = (
    <Link className="back-link" to={`${coursePath}/${courseId}`}>
      <Icon name="arrowLeft" size={16} /> Back to course
    </Link>
  );
  if (lesson.status === 'error') {
    const hidden = lesson.error instanceof ApiError && lesson.error.status === 404;
    return (
      <>
        {back}
        {hidden ? (
          <EmptyState
            title="Lesson not found"
            message="The lesson does not exist or you do not have access to it."
          />
        ) : (
          <ErrorState title="Lesson could not be loaded" message={errorMessage(lesson.error)} />
        )}
      </>
    );
  }
  if (lesson.status === 'loading') return <LoadingState label="Loading lesson…" />;
  const duration = lesson.data.durationSeconds;

  return (
    <>
      {back}
      <div className="page-header">
        <div>
          <h2 className="page-title">Checkpoints · {lesson.data.title}</h2>
          <p className="muted page-description">
            The video pauses at each checkpoint and asks a question. A wrong answer replays the
            video from the “replay from” time before another try.
          </p>
        </div>
        {duration !== null && (
          <div className="page-actions">
            <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>
              Add checkpoint
            </button>
          </div>
        )}
      </div>
      {toast && (
        <p role="status" className="alert alert-success">
          <Icon name="check" size={16} /> {toast}
        </p>
      )}
      {duration === null ? (
        <EmptyState
          icon="clock"
          title="Set the lesson’s duration first"
          message="Checkpoints are placed on the video’s timeline, so the lesson needs a duration."
        />
      ) : (
        <Card title="Timeline">
          {list.status === 'loading' && <LoadingState label="Loading checkpoints…" />}
          {list.status === 'error' && (
            <p className="alert alert-error">{errorMessage(list.error)}</p>
          )}
          {list.status === 'ok' && (
            <>
              <Timeline duration={duration} checkpoints={list.data.data} />
              {list.data.data.length === 0 ? (
                <p className="muted">No checkpoints yet.</p>
              ) : (
                <ol className="checkpoint-list" aria-label="Checkpoints">
                  {list.data.data.map((c, i) => (
                    <li key={c.id} className="checkpoint-item">
                      <span className="checkpoint-time">{formatTime(c.timestampSeconds)}</span>
                      <div className="checkpoint-text">
                        <p>{c.question?.content.prompt ?? 'Question unavailable'}</p>
                        <p className="muted">
                          Replay from {formatTime(c.replayFromSeconds)}
                          {c.question?.retired && ' · question retired in the bank'}
                        </p>
                      </div>
                      <div className="checkpoint-actions">
                        <button
                          type="button"
                          className="btn-link"
                          aria-label={`Edit checkpoint ${i + 1} at ${formatTime(c.timestampSeconds)}`}
                          onClick={() => setEditing(c)}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="btn-link danger"
                          aria-label={`Delete checkpoint ${i + 1} at ${formatTime(c.timestampSeconds)}`}
                          onClick={() => setDeleting(c)}
                        >
                          Delete
                        </button>
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </>
          )}
        </Card>
      )}

      {editing && me && duration !== null && (
        <CheckpointDialog
          courseId={courseId}
          videoId={videoId}
          duration={duration}
          existing={editing === 'new' ? null : editing}
          csrfToken={me.csrfToken}
          onCancel={() => setEditing(null)}
          onSaved={(c) =>
            done(
              editing === 'new'
                ? `Checkpoint added at ${formatTime(c.timestampSeconds)}.`
                : `Checkpoint saved at ${formatTime(c.timestampSeconds)}.`,
            )
          }
        />
      )}
      {deleting && me && (
        <ConfirmDialog
          title="Delete checkpoint"
          confirmLabel="Delete checkpoint"
          busy={deleteBusy}
          onCancel={() => {
            setDeleting(null);
            setDeleteError(null);
          }}
          onConfirm={() => {
            setDeleteBusy(true);
            deleteCheckpoint(videoId, deleting.id, me.csrfToken)
              .then(() => {
                setDeleteError(null);
                done('Checkpoint deleted.');
              })
              .catch((err: unknown) => setDeleteError(errorMessage(err)))
              .finally(() => setDeleteBusy(false));
          }}
        >
          <p>
            Delete the checkpoint at <strong>{formatTime(deleting.timestampSeconds)}</strong>?
          </p>
          {deleteError && (
            <p role="alert" className="alert alert-error">
              {deleteError}
            </p>
          )}
        </ConfirmDialog>
      )}
    </>
  );
}

/** The video as a bar with a marker per checkpoint and its replay range. */
function Timeline({ duration, checkpoints }: { duration: number; checkpoints: Checkpoint[] }) {
  const pct = (s: number) => `${Math.min(100, (s / Math.max(duration, 1)) * 100)}%`;
  return (
    <figure className="timeline" aria-label={`Video timeline, ${formatTime(duration)} long`}>
      <div className="timeline-bar">
        {checkpoints.map((c) => (
          <span key={c.id}>
            <span
              className="timeline-replay"
              style={{
                left: pct(c.replayFromSeconds),
                width: `calc(${pct(c.timestampSeconds)} - ${pct(c.replayFromSeconds)})`,
              }}
              aria-hidden="true"
            />
            <span
              className="timeline-marker"
              style={{ left: pct(c.timestampSeconds) }}
              title={`Checkpoint at ${formatTime(c.timestampSeconds)}`}
              aria-hidden="true"
            />
          </span>
        ))}
      </div>
      <figcaption className="timeline-scale">
        <span>00:00</span>
        <span>{formatTime(duration)}</span>
      </figcaption>
    </figure>
  );
}

function CheckpointDialog({
  courseId,
  videoId,
  duration,
  existing,
  csrfToken,
  onCancel,
  onSaved,
}: {
  courseId: string;
  videoId: string;
  duration: number;
  existing: Checkpoint | null;
  csrfToken: string;
  onCancel: () => void;
  onSaved: (c: Checkpoint) => void;
}) {
  const titleId = useId();
  const atId = useId();
  const replayId = useId();
  const bankFieldId = useId();
  const questionFieldId = useId();
  const [at, setAt] = useState(existing ? formatTime(existing.timestampSeconds) : '');
  const [replay, setReplay] = useState(existing ? formatTime(existing.replayFromSeconds) : '');
  const [bankId, setBankId] = useState('');
  const [questionId, setQuestionId] = useState(existing?.questionId ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const banks = useResource(`cp-banks|${courseId}`, (signal) => listCourseBanks(courseId, signal));
  const active = banks.status === 'ok' ? banks.data.data.filter((b) => b.status === 'ACTIVE') : [];
  const currentBank = bankId || active[0]?.id || '';
  const questions = useResource(`cp-questions|${courseId}|${currentBank}`, (signal) =>
    currentBank
      ? listCourseBankQuestions(courseId, currentBank, signal)
      : Promise.resolve({ data: [] }),
  );
  const options =
    questions.status === 'ok' ? questions.data.data.filter((q) => q.status === 'ACTIVE') : [];

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const timestamp = parseTime(at);
    const replayFrom = parseTime(replay);
    if (timestamp === null || replayFrom === null) {
      setError('Enter times as mm:ss, for example 02:30.');
      return;
    }
    if (replayFrom >= timestamp) {
      setError('“Replay from” must be before the checkpoint time.');
      return;
    }
    if (timestamp > duration) {
      setError(`The checkpoint must be within the video (${formatTime(duration)}).`);
      return;
    }
    if (!questionId) {
      setError('Choose a question.');
      return;
    }
    setBusy(true);
    setError(null);
    const body = { timestampSeconds: timestamp, replayFromSeconds: replayFrom, questionId };
    try {
      const saved = existing
        ? await updateCheckpoint(videoId, existing.id, body, csrfToken)
        : await createCheckpoint(videoId, body, csrfToken);
      onSaved(saved);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <div className="dialog-backdrop">
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !busy) onCancel();
        }}
      >
        <h2 id={titleId}>{existing ? 'Edit checkpoint' : 'Add checkpoint'}</h2>
        <form className="dialog-body stack" onSubmit={(e) => void submit(e)} noValidate>
          <div className="form-grid">
            <div className="form-field">
              <label htmlFor={atId} className="field-label">
                Pause at (mm:ss)
              </label>
              <input
                id={atId}
                className="input"
                inputMode="numeric"
                placeholder="02:30"
                value={at}
                autoFocus
                onChange={(e) => setAt(e.target.value)}
              />
            </div>
            <div className="form-field">
              <label htmlFor={replayId} className="field-label">
                Replay from (mm:ss)
              </label>
              <input
                id={replayId}
                className="input"
                inputMode="numeric"
                placeholder="02:10"
                value={replay}
                onChange={(e) => setReplay(e.target.value)}
              />
            </div>
          </div>
          <p className="muted">Video length {formatTime(duration)}.</p>
          {banks.status === 'loading' && <LoadingState label="Loading question banks…" />}
          {banks.status === 'error' && (
            <p className="alert alert-error">{errorMessage(banks.error)}</p>
          )}
          {banks.status === 'ok' &&
            (active.length === 0 ? (
              <p className="muted">This course has no active question bank yet.</p>
            ) : (
              <>
                <label htmlFor={bankFieldId} className="field-label">
                  Question bank
                </label>
                <select
                  id={bankFieldId}
                  className="input"
                  value={currentBank}
                  onChange={(e) => {
                    setBankId(e.target.value);
                    setQuestionId('');
                  }}
                >
                  {active.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
                <label htmlFor={questionFieldId} className="field-label">
                  Question
                </label>
                <select
                  id={questionFieldId}
                  className="input"
                  value={questionId}
                  onChange={(e) => setQuestionId(e.target.value)}
                >
                  <option value="">Choose a question</option>
                  {existing && !options.some((q) => q.id === existing.questionId) && (
                    <option value={existing.questionId}>
                      {existing.question?.content.prompt ?? 'Current question'}
                    </option>
                  )}
                  {options.map((q) => (
                    <option key={q.id} value={q.id}>
                      {q.prompt}
                    </option>
                  ))}
                </select>
              </>
            ))}
          {error && (
            <p role="alert" className="alert alert-error">
              {error}
            </p>
          )}
          <div className="dialog-actions">
            <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={busy}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Saving…' : existing ? 'Save checkpoint' : 'Add checkpoint'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
