import { useState, type FormEvent } from 'react';
import { useAuth } from '@/auth/authContext';
import { Card, LoadingState, Toggle } from '@/components/ui';
import {
  getAssessmentConfig,
  saveAssessmentConfig,
  type AssessmentConfig,
  type AssessmentRule,
  type AssessmentSettingsInput,
  type Course,
  type CourseVersion,
  type QuestionDifficulty,
} from '@/features/access/accessApi';
import { RestrictedNote } from '@/features/access/components';
import { errorMessage, useResource } from '@/features/admin/useResource';
import { formatDateTime } from '@/lib/format';

const DEFAULTS: AssessmentSettingsInput = {
  passMarkPercent: 70,
  maxAttempts: 3,
  questionCount: 10,
  selectionMode: 'RANDOM',
  questionBankId: null,
  rules: [],
};

const DIFFICULTY_LABEL: Record<QuestionDifficulty, string> = {
  EASY: 'Easy',
  MEDIUM: 'Medium',
  HARD: 'Hard',
};

/** Form state keeps numbers as text so a field can be cleared while typing. */
interface RuleDraft {
  topic: string;
  difficulty: QuestionDifficulty | '';
  questionCount: string;
}

interface Draft {
  passMarkPercent: string;
  maxAttempts: string;
  questionCount: string;
  random: boolean;
  rules: RuleDraft[];
}

const toDraft = (s: AssessmentSettingsInput): Draft => ({
  passMarkPercent: String(s.passMarkPercent),
  maxAttempts: String(s.maxAttempts),
  questionCount: String(s.questionCount),
  random: s.selectionMode === 'RANDOM',
  rules: s.rules.map((r) => ({
    topic: r.topic ?? '',
    difficulty: r.difficulty ?? '',
    questionCount: String(r.questionCount),
  })),
});

const whole = (text: string) => (/^\d+$/.test(text.trim()) ? Number(text) : NaN);

/** The same checks as the server (which stays the authority), so mistakes show at once. */
function checkDraft(d: Draft): Record<string, string> {
  const errors: Record<string, string> = {};
  const pass = whole(d.passMarkPercent);
  const attempts = whole(d.maxAttempts);
  const count = whole(d.questionCount);
  if (!(pass >= 0 && pass <= 100)) errors.passMarkPercent = 'Enter a whole number from 0 to 100.';
  if (!(attempts >= 1 && attempts <= 100)) errors.maxAttempts = 'Allow at least 1 attempt.';
  if (!(count >= 1 && count <= 500)) errors.questionCount = 'Enter 1 to 500 questions.';
  const seen = new Set<string>();
  d.rules.forEach((r, i) => {
    if (!r.topic.trim() && !r.difficulty)
      errors[`rule${i}`] = 'Choose a topic, a difficulty, or both.';
    else if (!(whole(r.questionCount) >= 1)) errors[`rule${i}`] = 'Draw at least 1 question.';
    const key = `${r.topic.trim().toLowerCase()}|${r.difficulty}`;
    if (!errors[`rule${i}`] && seen.has(key)) errors[`rule${i}`] = 'This rule repeats another one.';
    seen.add(key);
  });
  if (d.rules.length > 0 && !errors.questionCount) {
    const total = d.rules.reduce((sum, r) => sum + (whole(r.questionCount) || 0), 0);
    if (total !== count) {
      errors.rules = `The rules draw ${total} questions; the assessment has ${count}. They must match.`;
    }
  }
  return errors;
}

const toInput = (d: Draft, questionBankId: string | null): AssessmentSettingsInput => ({
  passMarkPercent: Number(d.passMarkPercent),
  maxAttempts: Number(d.maxAttempts),
  questionCount: Number(d.questionCount),
  selectionMode: d.random ? 'RANDOM' : 'FIXED',
  questionBankId,
  rules: d.rules.map((r): AssessmentRule => ({
    topic: r.topic.trim() || null,
    difficulty: r.difficulty || null,
    questionCount: Number(r.questionCount),
  })),
});

/**
 * Teacher: final-assessment settings of the draft version (SCRUM-19, Figma 321:204 "Create
 * Course — Step 4 Final assessment"): pass mark, attempts, number of questions and how they are
 * drawn from the question bank. The server decides who may edit (`editable`); published
 * versions are read-only.
 */
export function AssessmentSettingsSection({
  course,
  version,
}: {
  course: Course;
  version: CourseVersion | null;
}) {
  const [rev, setRev] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const loaded = useResource(`assessment|${course.id}|${version?.id}|${rev}`, (signal) =>
    version ? getAssessmentConfig(course.id, version.id, signal) : Promise.resolve(null),
  );

  if (!version) return null;
  if (loaded.status === 'loading') {
    return (
      <Card title="Final assessment">
        <LoadingState label="Loading assessment settings…" />
      </Card>
    );
  }
  if (loaded.status === 'error') {
    return (
      <Card title="Final assessment">
        <p className="alert alert-error">{errorMessage(loaded.error)}</p>
      </Card>
    );
  }
  const saved = loaded.data?.assessmentConfig ?? null;

  return (
    <div className="grid-2">
      {/* Keyed on the saved row, so the form restarts from the server's values after a save. */}
      <AssessmentForm
        key={saved?.updatedAt ?? 'new'}
        course={course}
        version={version}
        saved={saved}
        editable={loaded.data?.editable ?? false}
        notice={notice}
        onEdit={() => setNotice(null)}
        onSaved={() => {
          setNotice('Assessment settings saved.');
          setRev((r) => r + 1);
        }}
      />
      <AssessmentSummary saved={saved} />
    </div>
  );
}

function AssessmentForm({
  course,
  version,
  saved,
  editable,
  notice,
  onEdit,
  onSaved,
}: {
  course: Course;
  version: CourseVersion;
  saved: AssessmentConfig | null;
  editable: boolean;
  notice: string | null;
  onEdit: () => void;
  onSaved: () => void;
}) {
  const { state } = useAuth();
  const me = state.status === 'authenticated' ? state.user : null;
  const [draft, setDraft] = useState<Draft>(() => toDraft(saved ?? DEFAULTS));
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const errors = touched ? checkDraft(draft) : {};
  const set = (patch: Partial<Draft>) => {
    onEdit();
    setDraft((d) => ({ ...d, ...patch }));
  };
  const setRule = (i: number, patch: Partial<RuleDraft>) =>
    set({ rules: draft.rules.map((r, j) => (j === i ? { ...r, ...patch } : r)) });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!me || Object.keys(checkDraft(draft)).length > 0) return;
    setBusy(true);
    setError(null);
    try {
      await saveAssessmentConfig(
        course.id,
        version.id,
        toInput(draft, saved?.questionBankId ?? null),
        me.csrfToken,
      );
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const field = (
    key: 'passMarkPercent' | 'maxAttempts' | 'questionCount',
    label: string,
    suffix?: string,
  ) => (
    <div className="form-field">
      <label htmlFor={`assessment-${key}`} className="field-label">
        {label}
        {suffix && <span className="muted"> ({suffix})</span>}
      </label>
      <input
        id={`assessment-${key}`}
        className="input"
        inputMode="numeric"
        value={draft[key]}
        disabled={!editable}
        aria-invalid={!!errors[key]}
        aria-describedby={errors[key] ? `assessment-${key}-error` : undefined}
        onChange={(e) => set({ [key]: e.target.value })}
      />
      {errors[key] && (
        <p id={`assessment-${key}-error`} className="field-error">
          {errors[key]}
        </p>
      )}
    </div>
  );

  return (
    <Card title="Final assessment details">
      {!editable && (
        <RestrictedNote title="Read-only.">
          {version.status === 'DRAFT'
            ? 'Only the course owner with an active entitlement can change these settings.'
            : 'This version is published. Create a new draft version to change the assessment.'}
        </RestrictedNote>
      )}
      <form className="stack" onSubmit={(e) => void submit(e)} noValidate>
        <div className="form-grid">
          {field('passMarkPercent', 'Pass mark', '%')}
          {field('maxAttempts', 'Max attempts')}
          {field('questionCount', 'Number of questions')}
        </div>
        <Toggle
          id="assessment-random"
          label="Draw new questions for each attempt"
          description={
            draft.random
              ? 'Each attempt gets a fresh random draw from the question bank.'
              : 'Every learner gets the same fixed set of questions.'
          }
          checked={draft.random}
          onChange={(random) => editable && set({ random })}
        />

        <fieldset className="assessment-rules" disabled={!editable}>
          <legend className="field-label">Question selection rules</legend>
          <p className="muted">
            Optional. Without rules, questions come from the whole bank. With rules, their counts
            must add up to the number of questions.
          </p>
          {draft.rules.map((r, i) => (
            <div key={i} className="assessment-rule" aria-label={`Rule ${i + 1}`}>
              <input
                className="input"
                aria-label={`Rule ${i + 1} topic`}
                placeholder="Topic (any)"
                maxLength={100}
                value={r.topic}
                onChange={(e) => setRule(i, { topic: e.target.value })}
              />
              <select
                className="select"
                aria-label={`Rule ${i + 1} difficulty`}
                value={r.difficulty}
                onChange={(e) =>
                  setRule(i, { difficulty: e.target.value as QuestionDifficulty | '' })
                }
              >
                <option value="">Any difficulty</option>
                {(Object.keys(DIFFICULTY_LABEL) as QuestionDifficulty[]).map((d) => (
                  <option key={d} value={d}>
                    {DIFFICULTY_LABEL[d]}
                  </option>
                ))}
              </select>
              <input
                className="input"
                aria-label={`Rule ${i + 1} number of questions`}
                inputMode="numeric"
                value={r.questionCount}
                onChange={(e) => setRule(i, { questionCount: e.target.value })}
              />
              <button
                type="button"
                className="btn-link danger"
                onClick={() => set({ rules: draft.rules.filter((_, j) => j !== i) })}
              >
                Remove
              </button>
              {errors[`rule${i}`] && <p className="field-error">{errors[`rule${i}`]}</p>}
            </div>
          ))}
          {errors.rules && <p className="field-error">{errors.rules}</p>}
          {editable && (
            <div>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() =>
                  set({
                    rules: [...draft.rules, { topic: '', difficulty: '', questionCount: '1' }],
                  })
                }
              >
                Add rule
              </button>
            </div>
          )}
        </fieldset>

        {error && (
          <p role="alert" className="alert alert-error">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="alert alert-success">
            {notice}
          </p>
        )}
        {editable && (
          <div>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Saving…' : 'Save assessment settings'}
            </button>
          </div>
        )}
      </form>
    </Card>
  );
}

function AssessmentSummary({ saved }: { saved: AssessmentConfig | null }) {
  return (
    <Card title="Assessment summary">
      <p className="assessment-summary-count">
        {saved ? `${saved.questionCount} questions` : 'Not configured yet'}
      </p>
      {saved && (
        <dl className="assessment-summary">
          <div>
            <dt>Pass mark</dt>
            <dd>{saved.passMarkPercent}%</dd>
          </div>
          <div>
            <dt>Attempts allowed</dt>
            <dd>{saved.maxAttempts}</dd>
          </div>
          <div>
            <dt>Question order</dt>
            <dd>{saved.selectionMode === 'RANDOM' ? 'New draw each attempt' : 'Fixed set'}</dd>
          </div>
          <div>
            <dt>Selection rules</dt>
            <dd>{saved.rules.length === 0 ? 'Whole bank' : saved.rules.length}</dd>
          </div>
        </dl>
      )}
      {saved && <p className="muted">Last saved {formatDateTime(saved.updatedAt)}</p>}
      <p className="muted">
        The final assessment decides the certificate. Questions are added in the question bank.
      </p>
    </Card>
  );
}
