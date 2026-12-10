/**
 * Final-assessment configuration of one course version (SCRUM-19): the pass mark, the number
 * of attempts, and how questions are drawn from the question bank. Pure rules, no Express or
 * Prisma: the HTTP layer checks types and ranges, this module checks how the fields fit
 * together. PostgreSQL repeats the range checks (CHECK constraints) and refuses changes once
 * the version is no longer a DRAFT (trigger assessment_config_guard).
 */

export const SELECTION_MODES = ['RANDOM', 'FIXED'] as const;
/** RANDOM: a new draw for every attempt. FIXED: every learner gets the same questions. */
export type SelectionMode = (typeof SELECTION_MODES)[number];

export const QUESTION_DIFFICULTIES = ['EASY', 'MEDIUM', 'HARD'] as const;
export type QuestionDifficulty = (typeof QUESTION_DIFFICULTIES)[number];

export const ASSESSMENT_LIMITS = {
  passMarkPercent: { min: 0, max: 100 },
  maxAttempts: { min: 1, max: 100 },
  questionCount: { min: 1, max: 500 },
  rules: { max: 50 },
  topicLength: { max: 100 },
} as const;

/** "Draw `questionCount` questions about `topic` and/or of `difficulty`." */
export interface SelectionRule {
  topic: string | null;
  difficulty: QuestionDifficulty | null;
  questionCount: number;
}

export interface AssessmentSettings {
  passMarkPercent: number;
  maxAttempts: number;
  questionCount: number;
  selectionMode: SelectionMode;
  /** The bank to draw from. A plain id until the question bank (SCRUM-18) adds its table. */
  questionBankId: string | null;
  /** Empty: draw from the whole bank. Otherwise the rule counts add up to questionCount. */
  rules: SelectionRule[];
}

export interface AssessmentProblem {
  field: string;
  message: string;
}

const inRange = (n: number, { min, max }: { min: number; max: number }) =>
  Number.isInteger(n) && n >= min && n <= max;

/** Normalises a rule: trims the topic and treats a blank topic as "any topic". */
export function normaliseRule(rule: SelectionRule): SelectionRule {
  const topic = rule.topic?.trim() ?? '';
  return {
    topic: topic === '' ? null : topic,
    difficulty: rule.difficulty,
    questionCount: rule.questionCount,
  };
}

/**
 * Returns every problem with the settings (empty when valid). Callers normalise rules first.
 */
export function validateAssessmentSettings(s: AssessmentSettings): AssessmentProblem[] {
  const problems: AssessmentProblem[] = [];
  const L = ASSESSMENT_LIMITS;

  if (!inRange(s.passMarkPercent, L.passMarkPercent)) {
    problems.push({
      field: 'passMarkPercent',
      message: 'The pass mark must be a whole number from 0 to 100.',
    });
  }
  if (!inRange(s.maxAttempts, L.maxAttempts)) {
    problems.push({ field: 'maxAttempts', message: 'Allow at least 1 attempt (at most 100).' });
  }
  if (!inRange(s.questionCount, L.questionCount)) {
    problems.push({ field: 'questionCount', message: 'The assessment needs 1 to 500 questions.' });
  }
  if (s.rules.length > L.rules.max) {
    problems.push({ field: 'rules', message: `At most ${L.rules.max} selection rules.` });
  }

  const seen = new Set<string>();
  s.rules.forEach((rule, i) => {
    const field = `rules[${i}]`;
    if (rule.topic === null && rule.difficulty === null) {
      problems.push({ field, message: 'A rule needs a topic, a difficulty, or both.' });
    }
    if (rule.topic !== null && rule.topic.length > L.topicLength.max) {
      problems.push({ field: `${field}.topic`, message: 'A topic has at most 100 characters.' });
    }
    if (!inRange(rule.questionCount, { min: 1, max: L.questionCount.max })) {
      problems.push({
        field: `${field}.questionCount`,
        message: 'A rule draws at least 1 question.',
      });
    }
    const key = `${rule.topic?.toLowerCase() ?? ''}|${rule.difficulty ?? ''}`;
    if (seen.has(key)) {
      problems.push({ field, message: 'Two rules have the same topic and difficulty.' });
    }
    seen.add(key);
  });

  if (s.rules.length > 0) {
    const total = s.rules.reduce((sum, r) => sum + r.questionCount, 0);
    if (total !== s.questionCount) {
      problems.push({
        field: 'rules',
        message: `The rules draw ${total} questions, but the assessment has ${s.questionCount}. They must match.`,
      });
    }
  }
  return problems;
}
