/**
 * Reusable question bank rules (SCRUM-18). Pure domain: no Express or Prisma. The HTTP layer
 * checks types and lengths (z.strictObject); this module checks how a question's fields fit
 * together. PostgreSQL repeats the answer-key rules (CHECK question_revision_options_chk).
 */

export const QUESTION_TYPES = ['SINGLE_CHOICE', 'MULTIPLE_CHOICE', 'TRUE_FALSE'] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

/** Same values as the shared `question_difficulty` enum (SCRUM-19 selection rules). */
export const QUESTION_DIFFICULTIES = ['EASY', 'MEDIUM', 'HARD'] as const;
export type QuestionDifficulty = (typeof QUESTION_DIFFICULTIES)[number];

export const QUESTION_LIMITS = {
  options: { min: 2, max: 8 },
  prompt: 2000,
  optionText: 500,
  optionFeedback: 1000,
  explanation: 2000,
  topic: 100,
  bankName: 150,
  bankDescription: 2000,
} as const;

/** Texts of the two generated TRUE_FALSE options, in this order (checked by the database). */
export const TRUE_FALSE_TEXTS = ['True', 'False'] as const;

/** One answer option, answer key included. Only staff views may contain this shape. */
export interface QuestionOption {
  id: string;
  text: string;
  isCorrect: boolean;
  feedback: string | null;
}

/** The content of one immutable question revision. */
export interface QuestionContent {
  type: QuestionType;
  prompt: string;
  topic: string | null;
  difficulty: QuestionDifficulty;
  /** General feedback shown after answering (never to learners before they answer). */
  explanation: string | null;
  options: QuestionOption[];
}

interface CommonInput {
  prompt: string;
  topic: string | null;
  difficulty: QuestionDifficulty;
  explanation: string | null;
}

export interface ChoiceOptionInput {
  text: string;
  isCorrect: boolean;
  feedback: string | null;
}

/** Validated request content (the server generates option ids and TRUE_FALSE options). */
export type QuestionInput =
  | (CommonInput & { type: 'SINGLE_CHOICE' | 'MULTIPLE_CHOICE'; options: ChoiceOptionInput[] })
  | (CommonInput & { type: 'TRUE_FALSE'; correctAnswer: boolean });

export interface QuestionProblem {
  field: string;
  message: string;
}

const blankToNull = (s: string | null | undefined): string | null => {
  const t = s?.trim() ?? '';
  return t === '' ? null : t;
};

/**
 * Builds the stored content of a question from validated input: trims texts, turns blank
 * optional fields into null, gives every option a new id and generates the TRUE_FALSE options.
 */
export function buildQuestionContent(input: QuestionInput, newId: () => string): QuestionContent {
  const common = {
    type: input.type,
    prompt: input.prompt.trim(),
    topic: blankToNull(input.topic),
    difficulty: input.difficulty,
    explanation: blankToNull(input.explanation),
  };
  if (input.type === 'TRUE_FALSE') {
    return {
      ...common,
      options: TRUE_FALSE_TEXTS.map((text) => ({
        id: newId(),
        text,
        isCorrect: (text === 'True') === input.correctAnswer,
        feedback: null,
      })),
    };
  }
  return {
    ...common,
    options: input.options.map((o) => ({
      id: newId(),
      text: o.text.trim(),
      isCorrect: o.isCorrect,
      feedback: blankToNull(o.feedback),
    })),
  };
}

/** Returns every problem with the content (empty when valid). */
export function validateQuestionContent(q: QuestionContent): QuestionProblem[] {
  const problems: QuestionProblem[] = [];
  const L = QUESTION_LIMITS;
  if (q.prompt === '' || q.prompt.length > L.prompt) {
    problems.push({ field: 'prompt', message: `The question needs 1 to ${L.prompt} characters.` });
  }
  if (q.topic !== null && q.topic.length > L.topic) {
    problems.push({ field: 'topic', message: `A topic has at most ${L.topic} characters.` });
  }
  if (q.explanation !== null && q.explanation.length > L.explanation) {
    problems.push({ field: 'explanation', message: `At most ${L.explanation} characters.` });
  }
  const n = q.options.length;
  if (n < L.options.min || n > L.options.max) {
    problems.push({
      field: 'options',
      message: `A question has ${L.options.min} to ${L.options.max} options.`,
    });
  }
  const seen = new Set<string>();
  q.options.forEach((o, i) => {
    if (o.text === '' || o.text.length > L.optionText) {
      problems.push({ field: `options[${i}].text`, message: 'Each option needs a text.' });
    }
    if (o.feedback !== null && o.feedback.length > L.optionFeedback) {
      problems.push({
        field: `options[${i}].feedback`,
        message: `Option feedback has at most ${L.optionFeedback} characters.`,
      });
    }
    const key = o.text.toLowerCase();
    if (seen.has(key)) {
      problems.push({ field: `options[${i}].text`, message: 'Two options have the same text.' });
    }
    seen.add(key);
  });
  const correct = q.options.filter((o) => o.isCorrect).length;
  if (q.type === 'SINGLE_CHOICE' && correct !== 1) {
    problems.push({
      field: 'options',
      message: 'A single-choice question has exactly one answer.',
    });
  }
  if (q.type === 'MULTIPLE_CHOICE' && correct < 1) {
    problems.push({
      field: 'options',
      message: 'A multiple-choice question needs at least one correct answer.',
    });
  }
  if (
    q.type === 'TRUE_FALSE' &&
    (n !== 2 || correct !== 1 || q.options.some((o, i) => o.text !== TRUE_FALSE_TEXTS[i]))
  ) {
    problems.push({ field: 'options', message: 'A true/false question has one correct answer.' });
  }
  return problems;
}

// ── Learner view (for later sprints: quizzes and checkpoints) ──────────────────────────────

/**
 * What a learner may ever see of a question: no answer key (`isCorrect`), no option feedback,
 * no explanation, no topic or difficulty. Built field by field (allowlist), never by copying
 * and deleting, so a field added to QuestionContent can never leak by accident.
 */
export interface LearnerQuestionView {
  id: string;
  revision: number;
  type: QuestionType;
  prompt: string;
  options: Array<{ id: string; text: string }>;
}

export function toLearnerQuestion(q: {
  id: string;
  revision: number;
  content: Pick<QuestionContent, 'type' | 'prompt' | 'options'>;
}): LearnerQuestionView {
  return {
    id: q.id,
    revision: q.revision,
    type: q.content.type,
    prompt: q.content.prompt,
    options: q.content.options.map((o) => ({ id: o.id, text: o.text })),
  };
}
