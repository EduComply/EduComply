/**
 * SCRUM-18 pure rules: question bank policies (no database) and question content rules,
 * including the learner view that must never carry an answer key.
 */
import { describe, expect, it } from 'vitest';
import { evaluateEntitlement } from '../src/modules/access/domain/entitlements.js';
import {
  authorizeCourse,
  courseCapabilities,
  type Actor,
  type CourseScope,
  type DelegationScope,
} from '../src/modules/access/domain/policies.js';
import {
  buildQuestionContent,
  toLearnerQuestion,
  validateQuestionContent,
  type QuestionContent,
  type QuestionInput,
} from '../src/modules/questionBanks/domain/question.js';
import type { StoredRoleName } from '../src/modules/users/domain/roles.js';

const NOW = new Date('2026-12-11T10:00:00.000Z');

function actor(id: string, role: StoredRoleName, entitled = false, isActive = true): Actor {
  const ent = entitled
    ? {
        id: `ent-${id}`,
        userId: id,
        status: 'ACTIVE' as const,
        source: 'ADMIN_AUTHORIZATION' as const,
        canCreateCourse: true,
        canPublishCourse: true,
        validFrom: new Date(NOW.getTime() - 86_400_000),
        expiresAt: null,
        grantedAt: NOW,
        grantedById: 'admin',
        grantReason: 'test',
        activatedAt: NOW,
        activatedById: 'admin',
        revokedAt: null,
        revokedById: null,
        revocationReason: null,
      }
    : null;
  return { id, role, isActive, entitlement: evaluateEntitlement(ent, { role, isActive }, NOW) };
}

const teacher = actor('teacher', 'TEACHER', true);
const teacherNoEnt = actor('teacher', 'TEACHER');
const creator = actor('creator', 'COURSE_CREATOR');
const course: CourseScope = { id: 'c1', ownerId: 'teacher', ownerRole: 'TEACHER', status: 'DRAFT' };

function grant(over: Partial<DelegationScope> = {}): DelegationScope {
  return {
    id: 'p1',
    courseId: 'c1',
    creatorId: 'creator',
    scopeType: 'ENTIRE_COURSE',
    courseVersionId: null,
    moduleIds: [],
    canView: true,
    canEditVideos: false,
    canEditQuizzes: true,
    canSubmit: false,
    revokedAt: null,
    ...over,
  };
}
const selected = grant({ scopeType: 'SELECTED_MODULES', courseVersionId: 'v1', moduleIds: ['m1'] });

describe('question bank policies (course-level, no module)', () => {
  it('the owner reads always and changes with a course-creation entitlement', () => {
    expect(authorizeCourse(teacher, 'question_bank.view', { course })).toMatchObject({
      allowed: true,
      relation: 'OWNER',
    });
    expect(authorizeCourse(teacher, 'content.edit_quizzes', { course }).allowed).toBe(true);
    expect(authorizeCourse(teacherNoEnt, 'question_bank.view', { course }).allowed).toBe(true);
    expect(authorizeCourse(teacherNoEnt, 'content.edit_quizzes', { course })).toMatchObject({
      status: 403,
      reason: 'ENTITLEMENT_REQUIRED',
    });
  });

  it('an archived course: banks are readable but not changeable', () => {
    const archived = { ...course, status: 'ARCHIVED' as const };
    expect(authorizeCourse(teacher, 'question_bank.view', { course: archived }).allowed).toBe(true);
    expect(authorizeCourse(teacher, 'content.edit_quizzes', { course: archived })).toMatchObject({
      status: 403,
      reason: 'COURSE_ARCHIVED',
    });
  });

  it('ENTIRE_COURSE delegate with "edit quizzes" may read and change banks', () => {
    const r = { course, delegation: grant() };
    expect(authorizeCourse(creator, 'question_bank.view', r)).toMatchObject({
      allowed: true,
      relation: 'DELEGATED',
    });
    expect(authorizeCourse(creator, 'content.edit_quizzes', r).allowed).toBe(true);
    expect(courseCapabilities(creator, r)).toEqual(
      expect.arrayContaining(['question_bank.view', 'content.edit_quizzes']),
    );
  });

  it('a delegate without "edit quizzes" is refused (403)', () => {
    const r = { course, delegation: grant({ canEditQuizzes: false }) };
    for (const action of ['question_bank.view', 'content.edit_quizzes'] as const) {
      expect(authorizeCourse(creator, action, r)).toMatchObject({
        status: 403,
        reason: 'DELEGATE_NOT_PERMITTED',
      });
    }
  });

  it('a SELECTED_MODULES grant never widens into course-level bank rights (403)', () => {
    const r = { course, delegation: selected };
    expect(authorizeCourse(creator, 'question_bank.view', r)).toMatchObject({ status: 403 });
    expect(authorizeCourse(creator, 'content.edit_quizzes', r)).toMatchObject({ status: 403 });
    // Module-level quiz editing inside the scope is unchanged.
    expect(
      authorizeCourse(creator, 'content.edit_quizzes', {
        ...r,
        module: { id: 'm1', courseVersionId: 'v1' },
      }).allowed,
    ).toBe(true);
    // Other module actions still require a module, as before.
    expect(
      authorizeCourse(creator, 'content.edit_videos', { course, delegation: grant() }),
    ).toMatchObject({
      status: 403,
      reason: 'MODULE_REQUIRED',
    });
  });

  it('Admins, Learners, other Teachers and revoked or orphaned grants: not found (404)', () => {
    for (const who of [
      actor('admin', 'ADMIN'),
      actor('learner', 'LEARNER'),
      actor('teacher-2', 'TEACHER', true),
    ]) {
      for (const action of ['question_bank.view', 'content.edit_quizzes'] as const) {
        expect(authorizeCourse(who, action, { course })).toMatchObject({ status: 404 });
      }
    }
    expect(
      authorizeCourse(creator, 'question_bank.view', {
        course,
        delegation: grant({ revokedAt: NOW }),
      }),
    ).toMatchObject({ status: 404 });
    // F-01: a grant never outlives the owner's TEACHER role.
    expect(
      authorizeCourse(creator, 'content.edit_quizzes', {
        course: { ...course, ownerRole: 'LEARNER' },
        delegation: grant(),
      }),
    ).toMatchObject({ status: 404 });
    // An inactive account is refused before anything else.
    expect(
      authorizeCourse(actor('teacher', 'TEACHER', true, false), 'question_bank.view', { course }),
    ).toMatchObject({ status: 403, reason: 'ACCOUNT_INACTIVE' });
  });
});

let n = 0;
const ids = () => `opt-${++n}`;

const choice = (over: Partial<Extract<QuestionInput, { options: unknown }>> = {}) =>
  ({
    type: 'SINGLE_CHOICE',
    prompt: ' Pick one ',
    topic: '  ',
    difficulty: 'EASY',
    explanation: null,
    options: [
      { text: ' A ', isCorrect: true, feedback: 'Yes' },
      { text: 'B', isCorrect: false, feedback: ' ' },
    ],
    ...over,
  }) as QuestionInput;

describe('question content rules', () => {
  it('trims texts, turns blank optional fields into null and gives each option a new id', () => {
    const c = buildQuestionContent(choice(), ids);
    expect(c).toMatchObject({ prompt: 'Pick one', topic: null, explanation: null });
    expect(c.options).toEqual([
      { id: expect.stringMatching(/^opt-/), text: 'A', isCorrect: true, feedback: 'Yes' },
      { id: expect.stringMatching(/^opt-/), text: 'B', isCorrect: false, feedback: null },
    ]);
    expect(new Set(c.options.map((o) => o.id)).size).toBe(2);
    expect(validateQuestionContent(c)).toEqual([]);
  });

  it.each([true, false])('true/false generates True and False, correct answer %s', (answer) => {
    const c = buildQuestionContent(
      {
        type: 'TRUE_FALSE',
        prompt: 'P',
        topic: null,
        difficulty: 'HARD',
        explanation: null,
        correctAnswer: answer,
      },
      ids,
    );
    expect(c.options.map((o) => [o.text, o.isCorrect])).toEqual([
      ['True', answer],
      ['False', !answer],
    ]);
    expect(validateQuestionContent(c)).toEqual([]);
  });

  it('reports every broken rule', () => {
    const two = buildQuestionContent(
      choice({
        options: [
          { text: 'A', isCorrect: true, feedback: null },
          { text: 'a', isCorrect: true, feedback: null },
        ],
      }),
      ids,
    );
    expect(validateQuestionContent(two).map((p) => p.message)).toEqual([
      'Two options have the same text.',
      'A single-choice question has exactly one answer.',
    ]);
    const none: QuestionContent = {
      ...buildQuestionContent(choice(), ids),
      type: 'MULTIPLE_CHOICE',
      options: [
        { id: 'x', text: 'A', isCorrect: false, feedback: null },
        { id: 'y', text: 'B', isCorrect: false, feedback: null },
      ],
    };
    expect(validateQuestionContent(none)).toEqual([
      {
        field: 'options',
        message: 'A multiple-choice question needs at least one correct answer.',
      },
    ]);
    const badTf: QuestionContent = { ...none, type: 'TRUE_FALSE' };
    expect(validateQuestionContent(badTf).map((p) => p.field)).toEqual(['options']);
    const tooFew: QuestionContent = { ...none, options: [none.options[0]!] };
    expect(validateQuestionContent(tooFew)[0]).toMatchObject({ field: 'options' });
  });
});

describe('learner view (never an answer key)', () => {
  const secret = buildQuestionContent(
    choice({
      explanation: 'SECRET-EXPLANATION',
      topic: 'SECRET-TOPIC',
      options: [
        { text: 'Right', isCorrect: true, feedback: 'SECRET-FEEDBACK' },
        { text: 'Wrong', isCorrect: false, feedback: 'SECRET-FEEDBACK-2' },
      ],
    }),
    ids,
  );

  it('contains exactly the allowed fields, at every level', () => {
    const v = toLearnerQuestion({ id: 'q1', revision: 3, content: secret });
    expect(Object.keys(v).sort()).toEqual(['id', 'options', 'prompt', 'revision', 'type']);
    for (const o of v.options) expect(Object.keys(o).sort()).toEqual(['id', 'text']);
    const json = JSON.stringify(v);
    expect(json).not.toMatch(/isCorrect|feedback|explanation|SECRET|difficulty|topic/);
    expect(v.options.map((o) => o.text)).toEqual(['Right', 'Wrong']);
  });

  it('extra fields on the input object never pass through (allowlist, not copy-and-delete)', () => {
    const polluted = {
      id: 'q1',
      revision: 1,
      answerKey: ['Right'],
      content: {
        ...secret,
        correct: 'Right',
        options: secret.options.map((o) => ({ ...o, score: 1, isCorrect: true })),
      },
    };
    const json = JSON.stringify(toLearnerQuestion(polluted));
    expect(json).not.toMatch(/answerKey|correct|score|isCorrect/i);
  });
});
