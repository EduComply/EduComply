/**
 * SCRUM-18 question banks through the HTTP layer (MOCKED IdP, fake Redis, in-memory users,
 * access and bank stores; real routing, guards, CSRF, validation, policies, RFC 9457 errors).
 */
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { buildAuthApp, login, type LoggedIn } from './support/authHarness.js';

async function setup() {
  const ctx = buildAuthApp();
  const admin = await login(ctx, { subject: 'a', email: 'admin@uni.test', role: 'ADMIN' });
  const teacher = await login(ctx, { subject: 't', email: 'teacher@uni.test', role: 'TEACHER' });
  const teacher2 = await login(ctx, { subject: 't2', email: 't2@uni.test', role: 'TEACHER' });
  const creator = await login(ctx, {
    subject: 'c',
    email: 'creator@uni.test',
    role: 'COURSE_CREATOR',
  });
  const learner = await login(ctx, { subject: 'l', email: 'learner@uni.test' });
  return { ctx, admin, teacher, teacher2, creator, learner };
}
type Ctx = Awaited<ReturnType<typeof setup>>['ctx'];

const get = (ctx: Ctx, who: LoggedIn, path: string) =>
  request(ctx.app).get(`/api/v1${path}`).set('Cookie', who.cookie);
const send = (
  ctx: Ctx,
  who: LoggedIn,
  method: 'post' | 'patch' | 'put' | 'delete',
  path: string,
  body: object = {},
) =>
  request(ctx.app)
    [method](`/api/v1${path}`)
    .set('Cookie', who.cookie)
    .set('X-CSRF-Token', who.csrf)
    .send(body);

const entitle = (ctx: Ctx, admin: LoggedIn, who: LoggedIn) =>
  send(ctx, admin, 'post', `/users/${who.userId}/entitlements`, {
    canCreateCourse: true,
    canPublishCourse: true,
    activate: true,
    reason: 'annual plan authorized',
  }).expect(201);

/** Entitled Teacher with a course (draft version and two modules). */
async function teacherCourse(ctx: Ctx, admin: LoggedIn, teacher: LoggedIn, title = 'Safety') {
  await entitle(ctx, admin, teacher);
  const course = await send(ctx, teacher, 'post', '/courses', { title }).expect(201);
  const courseId = course.body.id as string;
  const versionId = course.body.draftVersionId as string;
  const m1 = await send(
    ctx,
    teacher,
    'post',
    `/courses/${courseId}/versions/${versionId}/modules`,
    {
      title: 'Basics',
    },
  ).expect(201);
  return { courseId, versionId, m1: m1.body.id as string };
}

const delegate = (
  ctx: Ctx,
  teacher: LoggedIn,
  courseId: string,
  creator: LoggedIn,
  over: object = {},
) =>
  send(ctx, teacher, 'post', `/courses/${courseId}/creator-permissions`, {
    creatorId: creator.userId,
    scopeType: 'ENTIRE_COURSE',
    canView: true,
    canEditVideos: false,
    canEditQuizzes: true,
    canSubmit: false,
    ...over,
  }).expect(201);

const single = {
  type: 'SINGLE_CHOICE',
  prompt: 'Which extinguisher is used on electrical fires?',
  topic: 'Fire safety',
  difficulty: 'MEDIUM',
  explanation: 'CO2 does not conduct electricity.',
  options: [
    { text: 'Water', isCorrect: false, feedback: 'Water conducts electricity.' },
    { text: 'CO2', isCorrect: true },
    { text: 'Foam', isCorrect: false },
  ],
};
const multiple = {
  type: 'MULTIPLE_CHOICE',
  prompt: 'Which are personal protective equipment?',
  difficulty: 'EASY',
  options: [
    { text: 'Gloves', isCorrect: true },
    { text: 'Goggles', isCorrect: true },
    { text: 'Stapler', isCorrect: false },
  ],
};
const trueFalse = {
  type: 'TRUE_FALSE',
  prompt: 'Fire exits may be locked during work hours.',
  topic: 'Fire safety',
  difficulty: 'EASY',
  correctAnswer: false,
};

const banksPath = (courseId: string) => `/courses/${courseId}/question-banks`;

describe('question bank CRUD by the course owner', () => {
  it('creates, lists, reads, renames and archives a bank, each change audited', async () => {
    const { ctx, admin, teacher } = await setup();
    const { courseId } = await teacherCourse(ctx, admin, teacher);

    const created = await send(ctx, teacher, 'post', banksPath(courseId), {
      name: '  Fire safety  ',
      description: 'Module 1 checks',
    });
    expect(created.status).toBe(201);
    expect(created.headers.location).toBe(`/api/v1${banksPath(courseId)}/${created.body.id}`);
    expect(created.body).toMatchObject({
      courseId,
      name: 'Fire safety',
      description: 'Module 1 checks',
      status: 'ACTIVE',
      questionCount: 0,
      createdBy: { id: teacher.userId },
    });
    const bankId = created.body.id as string;

    const list = await get(ctx, teacher, banksPath(courseId));
    expect(list.body.data.map((b: { id: string }) => b.id)).toEqual([bankId]);
    expect(list.body.page).toEqual({ nextCursor: null, limit: 25 });

    const renamed = await send(ctx, teacher, 'patch', `${banksPath(courseId)}/${bankId}`, {
      name: 'Fire & evacuation',
      description: null,
    });
    expect(renamed.body).toMatchObject({ name: 'Fire & evacuation', description: null });

    const archived = await send(ctx, teacher, 'post', `${banksPath(courseId)}/${bankId}/archive`);
    expect(archived.body).toMatchObject({ status: 'ARCHIVED', archivedAt: expect.any(String) });
    expect((await get(ctx, teacher, banksPath(courseId))).body.data).toEqual([]);
    expect(
      (await get(ctx, teacher, `${banksPath(courseId)}?includeArchived=true`)).body.data,
    ).toHaveLength(1);

    // Archived banks are read-only (one-way).
    for (const res of [
      await send(ctx, teacher, 'patch', `${banksPath(courseId)}/${bankId}`, { name: 'X' }),
      await send(ctx, teacher, 'post', `${banksPath(courseId)}/${bankId}/archive`),
      await send(ctx, teacher, 'post', `${banksPath(courseId)}/${bankId}/questions`, single),
    ]) {
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('BANK_ARCHIVED');
    }

    const audit = ctx.store.state.audit.filter((e) => e.targetId === bankId);
    expect(audit.map((e) => e.action)).toEqual([
      'question_bank.created',
      'question_bank.updated',
      'question_bank.archived',
    ]);
    expect(audit.every((e) => e.actorId === teacher.userId)).toBe(true);
  });

  it('refuses a second active bank with the same name (case-insensitive), but not after archiving', async () => {
    const { ctx, admin, teacher } = await setup();
    const { courseId } = await teacherCourse(ctx, admin, teacher);
    const first = await send(ctx, teacher, 'post', banksPath(courseId), { name: 'Hazards' });
    const dup = await send(ctx, teacher, 'post', banksPath(courseId), { name: 'HAZARDS' });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('BANK_NAME_TAKEN');
    await send(ctx, teacher, 'post', `${banksPath(courseId)}/${first.body.id}/archive`).expect(200);
    await send(ctx, teacher, 'post', banksPath(courseId), { name: 'Hazards' }).expect(201);
  });

  it('creates, reads, filters, revises and retires questions; revisions are kept', async () => {
    const { ctx, admin, teacher } = await setup();
    const { courseId } = await teacherCourse(ctx, admin, teacher);
    const bank = await send(ctx, teacher, 'post', banksPath(courseId), { name: 'Fire' });
    const qPath = `${banksPath(courseId)}/${bank.body.id}/questions`;

    const q1 = await send(ctx, teacher, 'post', qPath, single);
    expect(q1.status).toBe(201);
    expect(q1.body).toMatchObject({
      bankId: bank.body.id,
      courseId,
      revision: 1,
      status: 'ACTIVE',
      type: 'SINGLE_CHOICE',
      topic: 'Fire safety',
      difficulty: 'MEDIUM',
      explanation: 'CO2 does not conduct electricity.',
      createdBy: { id: teacher.userId },
    });
    expect(q1.body.options).toEqual([
      {
        id: expect.any(String),
        text: 'Water',
        isCorrect: false,
        feedback: 'Water conducts electricity.',
      },
      { id: expect.any(String), text: 'CO2', isCorrect: true, feedback: null },
      { id: expect.any(String), text: 'Foam', isCorrect: false, feedback: null },
    ]);
    const q2 = await send(ctx, teacher, 'post', qPath, multiple).expect(201);
    expect(q2.body).toMatchObject({ topic: null, explanation: null });
    const q3 = await send(ctx, teacher, 'post', qPath, trueFalse).expect(201);
    expect(q3.body.options).toEqual([
      { id: expect.any(String), text: 'True', isCorrect: false, feedback: null },
      { id: expect.any(String), text: 'False', isCorrect: true, feedback: null },
    ]);

    const all = await get(ctx, teacher, qPath);
    expect(all.body.data.map((q: { id: string }) => q.id)).toEqual([
      q3.body.id,
      q2.body.id,
      q1.body.id,
    ]);
    const byTopic = await get(ctx, teacher, `${qPath}?topic=fire%20safety`);
    expect(byTopic.body.data).toHaveLength(2);
    const byType = await get(ctx, teacher, `${qPath}?type=MULTIPLE_CHOICE&difficulty=EASY`);
    expect(byType.body.data.map((q: { id: string }) => q.id)).toEqual([q2.body.id]);
    const paged = await get(ctx, teacher, `${qPath}?limit=2`);
    expect(paged.body.data).toHaveLength(2);
    const next = await get(ctx, teacher, `${qPath}?limit=2&cursor=${paged.body.page.nextCursor}`);
    expect(next.body.data.map((q: { id: string }) => q.id)).toEqual([q1.body.id]);

    const detail = await get(ctx, teacher, `${banksPath(courseId)}/${bank.body.id}`);
    expect(detail.body).toMatchObject({
      questionCount: 3,
      editable: true,
      stats: {
        byTopic: [
          { topic: 'Fire safety', count: 2 },
          { topic: null, count: 1 },
        ],
        byDifficulty: { EASY: 2, MEDIUM: 1, HARD: 0 },
      },
    });

    const revised = await send(ctx, teacher, 'put', `${qPath}/${q1.body.id}`, {
      ...single,
      baseRevision: 1,
      difficulty: 'HARD',
      options: [
        { text: 'Water', isCorrect: false },
        { text: 'CO2', isCorrect: true },
      ],
    });
    expect(revised.status).toBe(200);
    expect(revised.body).toMatchObject({ id: q1.body.id, revision: 2, difficulty: 'HARD' });
    expect(revised.body.options).toHaveLength(2);
    // Earlier revisions are never changed (published versions may pin them).
    const history = ctx.bankStore.revisions(q1.body.id);
    expect(history.map((r) => [r.number, r.content.difficulty, r.content.options.length])).toEqual([
      [1, 'MEDIUM', 3],
      [2, 'HARD', 2],
    ]);

    // A save based on an old revision would overwrite someone else's change: refused.
    const stale = await send(ctx, teacher, 'put', `${qPath}/${q1.body.id}`, {
      ...single,
      baseRevision: 1,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('STALE_REVISION');

    expect((await send(ctx, teacher, 'delete', `${qPath}/${q1.body.id}`)).status).toBe(204);
    const retired = await get(ctx, teacher, `${qPath}/${q1.body.id}`);
    expect(retired.body).toMatchObject({ status: 'RETIRED', retiredAt: expect.any(String) });
    expect((await get(ctx, teacher, qPath)).body.data).toHaveLength(2);
    expect((await get(ctx, teacher, `${qPath}?includeRetired=true`)).body.data).toHaveLength(3);
    for (const res of [
      await send(ctx, teacher, 'delete', `${qPath}/${q1.body.id}`),
      await send(ctx, teacher, 'put', `${qPath}/${q1.body.id}`, { ...single, baseRevision: 2 }),
    ]) {
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('QUESTION_RETIRED');
    }

    const actions = ctx.store.state.audit
      .filter((e) => e.targetId === q1.body.id)
      .map((e) => [e.action, e.metadata?.revision]);
    expect(actions).toEqual([
      ['question.created', 1],
      ['question.revised', 2],
      ['question.retired', 2],
    ]);
  });
});

describe('question validation', () => {
  it.each([
    [
      'single choice with two correct answers',
      {
        ...single,
        options: [
          { text: 'A', isCorrect: true },
          { text: 'B', isCorrect: true },
        ],
      },
      422,
    ],
    [
      'single choice with no correct answer',
      {
        ...single,
        options: [
          { text: 'A', isCorrect: false },
          { text: 'B', isCorrect: false },
        ],
      },
      422,
    ],
    [
      'multiple choice with no correct answer',
      {
        ...multiple,
        options: [
          { text: 'A', isCorrect: false },
          { text: 'B', isCorrect: false },
        ],
      },
      422,
    ],
    [
      'duplicate option texts',
      {
        ...multiple,
        options: [
          { text: 'Gloves', isCorrect: true },
          { text: ' gloves ', isCorrect: false },
        ],
      },
      422,
    ],
    ['one option only', { ...single, options: [{ text: 'A', isCorrect: true }] }, 400],
    [
      'nine options',
      {
        ...multiple,
        options: Array.from({ length: 9 }, (_, i) => ({
          text: `Option ${i}`,
          isCorrect: i === 0,
        })),
      },
      400,
    ],
    ['unknown type', { ...single, type: 'ESSAY' }, 400],
    ['true/false with options instead of correctAnswer', { ...trueFalse, options: [] }, 400],
    ['true/false with a string answer', { ...trueFalse, correctAnswer: 'false' }, 400],
    ['blank prompt', { ...single, prompt: '   ' }, 400],
    ['missing difficulty', { ...single, difficulty: undefined }, 400],
    ['unknown difficulty', { ...single, difficulty: 'EXTREME' }, 400],
    ['topic over 100 characters', { ...single, topic: 'x'.repeat(101) }, 400],
    [
      'caller-supplied option id',
      {
        ...single,
        options: [
          { id: 'mine', text: 'A', isCorrect: true },
          { text: 'B', isCorrect: false },
        ],
      },
      400,
    ],
  ])('rejects %s (%i)', async (_label, body, status) => {
    const { ctx, admin, teacher } = await setup();
    const { courseId } = await teacherCourse(ctx, admin, teacher);
    const bank = await send(ctx, teacher, 'post', banksPath(courseId), { name: 'B' });
    const res = await send(
      ctx,
      teacher,
      'post',
      `${banksPath(courseId)}/${bank.body.id}/questions`,
      body,
    );
    expect(res.status).toBe(status);
    expect(res.body.code).toBe(status === 400 ? 'VALIDATION_FAILED' : 'INVALID_QUESTION');
    expect(ctx.bankStore.state.questions).toHaveLength(0);
  });

  it('never takes ownership, author, course or status from the request body', async () => {
    const { ctx, admin, teacher, teacher2 } = await setup();
    const { courseId } = await teacherCourse(ctx, admin, teacher);
    for (const extra of [
      { ownerId: teacher2.userId },
      { createdById: teacher2.userId },
      { courseId },
      { status: 'ARCHIVED' },
    ]) {
      const res = await send(ctx, teacher, 'post', banksPath(courseId), { name: 'B', ...extra });
      expect(res.status).toBe(400);
    }
    const bank = await send(ctx, teacher, 'post', banksPath(courseId), { name: 'B' });
    const qPath = `${banksPath(courseId)}/${bank.body.id}/questions`;
    for (const extra of [
      { createdById: teacher2.userId },
      { status: 'RETIRED' },
      { revision: 7 },
    ]) {
      expect((await send(ctx, teacher, 'post', qPath, { ...single, ...extra })).status).toBe(400);
    }
    expect(
      (await send(ctx, teacher, 'patch', `${banksPath(courseId)}/${bank.body.id}`, {})).status,
    ).toBe(400);
    const q = await send(ctx, teacher, 'post', qPath, single);
    // A revision must say which revision it is based on.
    expect((await send(ctx, teacher, 'put', `${qPath}/${q.body.id}`, single)).status).toBe(400);
  });

  it('requires the CSRF token for every change', async () => {
    const { ctx, admin, teacher } = await setup();
    const { courseId } = await teacherCourse(ctx, admin, teacher);
    const res = await request(ctx.app)
      .post(`/api/v1${banksPath(courseId)}`)
      .set('Cookie', teacher.cookie)
      .send({ name: 'No token' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('CSRF_INVALID');
  });
});

describe('who may manage question banks', () => {
  async function withBank() {
    const s = await setup();
    const course = await teacherCourse(s.ctx, s.admin, s.teacher);
    const bank = await send(s.ctx, s.teacher, 'post', banksPath(course.courseId), { name: 'Fire' });
    const qPath = `${banksPath(course.courseId)}/${bank.body.id}/questions`;
    const q = await send(s.ctx, s.teacher, 'post', qPath, single);
    return {
      ...s,
      ...course,
      bankId: bank.body.id as string,
      qPath,
      questionId: q.body.id as string,
    };
  }

  it('Admins, Learners and other Teachers get 404 for reads and writes', async () => {
    const { ctx, admin, learner, teacher2, courseId, bankId, qPath, questionId } = await withBank();
    for (const who of [admin, learner, teacher2]) {
      for (const res of [
        await get(ctx, who, banksPath(courseId)),
        await get(ctx, who, `${banksPath(courseId)}/${bankId}`),
        await get(ctx, who, qPath),
        await get(ctx, who, `${qPath}/${questionId}`),
        await send(ctx, who, 'post', banksPath(courseId), { name: 'Mine' }),
        await send(ctx, who, 'post', qPath, single),
        await send(ctx, who, 'put', `${qPath}/${questionId}`, { ...single, baseRevision: 1 }),
        await send(ctx, who, 'delete', `${qPath}/${questionId}`),
      ]) {
        expect(res.status).toBe(404);
        expect(res.body.code).toBe('NOT_FOUND');
        // No answer key or question text leaks in an error.
        expect(JSON.stringify(res.body)).not.toMatch(/isCorrect|CO2|extinguisher/);
      }
    }
    // Refused writes are recorded (best effort), nothing else changed.
    const denied = ctx.store.state.audit.filter((e) => e.action === 'authz.denied');
    expect(denied.length).toBeGreaterThanOrEqual(12);
    expect(ctx.bankStore.state.questions).toHaveLength(1);
  });

  it('the owner can read but not change banks without an effective entitlement (403)', async () => {
    const { ctx, admin, teacher, courseId, qPath } = await withBank();
    const ents = (await get(ctx, admin, `/users/${teacher.userId}/entitlements`)).body.data;
    await send(ctx, admin, 'post', `/entitlements/${ents[0].id}/revoke`, {
      reason: 'plan ended',
    }).expect(200);
    expect((await get(ctx, teacher, qPath)).status).toBe(200);
    const res = await send(ctx, teacher, 'post', qPath, single);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ENTITLEMENT_REQUIRED');
    const detail = await get(ctx, teacher, banksPath(courseId));
    expect(detail.status).toBe(200);
  });

  it('a delegated Course Creator with an ENTIRE_COURSE "edit quizzes" grant manages banks', async () => {
    const { ctx, teacher, creator, courseId, qPath, questionId } = await withBank();
    await delegate(ctx, teacher, courseId, creator);
    expect((await get(ctx, creator, qPath)).body.data).toHaveLength(1);
    const created = await send(ctx, creator, 'post', qPath, trueFalse);
    expect(created.status).toBe(201);
    expect(created.body.createdBy.id).toBe(creator.userId);
    const revised = await send(ctx, creator, 'put', `${qPath}/${questionId}`, {
      ...single,
      baseRevision: 1,
      prompt: 'Updated by the creator',
    });
    expect(revised.body).toMatchObject({ revision: 2, revisedBy: { id: creator.userId } });
    const bank = await send(ctx, creator, 'post', banksPath(courseId), { name: 'Creator bank' });
    expect(bank.status).toBe(201);
  });

  it('delegates without "edit quizzes" or with only SELECTED_MODULES scope are refused (403)', async () => {
    const noQuiz = await withBank();
    await delegate(noQuiz.ctx, noQuiz.teacher, noQuiz.courseId, noQuiz.creator, {
      canEditQuizzes: false,
      canEditVideos: true,
    });
    for (const res of [
      await get(noQuiz.ctx, noQuiz.creator, noQuiz.qPath),
      await send(noQuiz.ctx, noQuiz.creator, 'post', noQuiz.qPath, single),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('FORBIDDEN');
    }

    // A grant for one module never widens into course-level question bank rights.
    const scoped = await withBank();
    await delegate(scoped.ctx, scoped.teacher, scoped.courseId, scoped.creator, {
      scopeType: 'SELECTED_MODULES',
      courseVersionId: scoped.versionId,
      moduleIds: [scoped.m1],
    });
    for (const res of [
      await get(scoped.ctx, scoped.creator, scoped.qPath),
      await send(scoped.ctx, scoped.creator, 'post', scoped.qPath, single),
      await send(scoped.ctx, scoped.creator, 'post', banksPath(scoped.courseId), { name: 'X' }),
    ]) {
      expect(res.status).toBe(403);
    }
  });

  it('revoking the grant ends access on the next request (404)', async () => {
    const { ctx, teacher, creator, courseId, qPath } = await withBank();
    const grant = await delegate(ctx, teacher, courseId, creator);
    await send(ctx, creator, 'post', qPath, trueFalse).expect(201);
    await send(ctx, teacher, 'post', `/creator-permissions/${grant.body.id}/revoke`, {
      reason: 'work finished',
    }).expect(200);
    expect((await get(ctx, creator, qPath)).status).toBe(404);
    expect((await send(ctx, creator, 'post', qPath, trueFalse)).status).toBe(404);
  });

  it('an Independent Course Creator manages banks on their own course', async () => {
    const { ctx, admin, creator } = await setup();
    const { courseId } = await teacherCourse(ctx, admin, creator, 'Own course');
    const bank = await send(ctx, creator, 'post', banksPath(courseId), { name: 'Own' });
    expect(bank.status).toBe(201);
    await send(
      ctx,
      creator,
      'post',
      `${banksPath(courseId)}/${bank.body.id}/questions`,
      multiple,
    ).expect(201);
  });

  it('ids of another course or bank are not found (404), never cross-linked', async () => {
    const { ctx, admin, teacher, teacher2, courseId, bankId, qPath, questionId } = await withBank();
    const other = await teacherCourse(ctx, admin, teacher2, 'Other');
    const otherBank = await send(ctx, teacher2, 'post', banksPath(other.courseId), { name: 'O' });
    const mine = await send(ctx, teacher, 'post', banksPath(courseId), { name: 'Second' });

    // Teacher 2 cannot reach teacher 1's bank through their own course id.
    expect((await get(ctx, teacher2, `${banksPath(other.courseId)}/${bankId}`)).status).toBe(404);
    expect(
      (
        await send(
          ctx,
          teacher2,
          'post',
          `${banksPath(other.courseId)}/${bankId}/questions`,
          single,
        )
      ).status,
    ).toBe(404);
    // The owner cannot reach a question through another bank of the same course.
    expect(
      (await get(ctx, teacher, `${banksPath(courseId)}/${mine.body.id}/questions/${questionId}`))
        .status,
    ).toBe(404);
    // …nor another course's bank through their own course.
    expect((await get(ctx, teacher, `${banksPath(courseId)}/${otherBank.body.id}`)).status).toBe(
      404,
    );
    expect((await get(ctx, teacher, `${qPath}/${questionId}`)).status).toBe(200);
  });

  it('an archived course is read-only for banks (403) but still readable by its owner', async () => {
    const { ctx, teacher, courseId, qPath } = await withBank();
    ctx.store.state.courses.find((c) => c.id === courseId)!.status = 'ARCHIVED';
    expect((await get(ctx, teacher, qPath)).status).toBe(200);
    const res = await send(ctx, teacher, 'post', qPath, single);
    expect(res.status).toBe(403);
  });
});

describe('audit and rollback', () => {
  it('a failed commit leaves neither the question nor its audit event', async () => {
    const { ctx, admin, teacher } = await setup();
    const { courseId } = await teacherCourse(ctx, admin, teacher);
    const bank = await send(ctx, teacher, 'post', banksPath(courseId), { name: 'B' });
    const auditBefore = ctx.store.state.audit.length;
    ctx.store.failNextCommit = true;
    const res = await send(
      ctx,
      teacher,
      'post',
      `${banksPath(courseId)}/${bank.body.id}/questions`,
      single,
    );
    expect(res.status).toBe(500);
    expect(ctx.bankStore.state.questions).toHaveLength(0);
    expect(ctx.store.state.audit).toHaveLength(auditBefore);
  });
});
