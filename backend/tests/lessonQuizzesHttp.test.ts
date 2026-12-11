/**
 * SCRUM-59 quiz endpoints over HTTP (MOCKED IdP, fake Redis, in-memory stores; real routing,
 * guards, CSRF, strict validation, policies and RFC 9457 error mapping).
 */
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { buildAuthApp, login, type LoggedIn } from './support/authHarness.js';

type Ctx = ReturnType<typeof buildAuthApp>;

const get = (ctx: Ctx, who: LoggedIn, path: string) =>
  request(ctx.app).get(`/api/v1${path}`).set('Cookie', who.cookie);
function send(
  ctx: Ctx,
  who: LoggedIn,
  method: 'post' | 'put',
  path: string,
  body?: object,
  csrf = true,
) {
  let r = request(ctx.app)[method](`/api/v1${path}`).set('Cookie', who.cookie);
  if (csrf) r = r.set('X-CSRF-Token', who.csrf);
  return body ? r.send(body) : r;
}

async function setup() {
  const ctx = buildAuthApp();
  const admin = await login(ctx, { subject: 'a', email: 'admin@uni.test', role: 'ADMIN' });
  const teacher = await login(ctx, { subject: 't', email: 'teacher@uni.test', role: 'TEACHER' });
  const learner = await login(ctx, { subject: 'l', email: 'learner@uni.test' });
  await send(ctx, admin, 'post', `/users/${teacher.userId}/entitlements`, {
    canCreateCourse: true,
    canPublishCourse: true,
    activate: true,
    reason: 'annual plan authorized',
  });
  const course = await send(ctx, teacher, 'post', '/courses', { title: 'Respect at Work' });
  const courseId = course.body.id as string;
  const versionId = course.body.draftVersionId as string;
  const m = await send(ctx, teacher, 'post', `/courses/${courseId}/versions/${versionId}/modules`, {
    title: 'Module 1',
  });
  const v = await send(
    ctx,
    teacher,
    'post',
    `/courses/${courseId}/versions/${versionId}/modules/${m.body.id as string}/videos`,
    { title: 'Intro' },
  );
  const bank = await send(ctx, teacher, 'post', `/courses/${courseId}/question-banks`, {
    name: 'Main bank',
  });
  const question = await send(
    ctx,
    teacher,
    'post',
    `/courses/${courseId}/question-banks/${bank.body.id as string}/questions`,
    {
      type: 'TRUE_FALSE',
      prompt: 'Is respect expected at work?',
      difficulty: 'EASY',
      correctAnswer: true,
    },
  );
  return {
    ctx,
    teacher,
    learner,
    videoId: v.body.id as string,
    questionId: question.body.id as string,
  };
}

describe('lesson quiz endpoints', () => {
  it('saves PRE and POST quizzes, returns staff and learner views', async () => {
    const { ctx, teacher, videoId, questionId } = await setup();
    expect(questionId).toBeTruthy();
    const pre = await send(ctx, teacher, 'put', `/videos/${videoId}/quizzes/pre`, {
      questionIds: [questionId],
    });
    expect(pre.status).toBe(200);
    expect(pre.body.pre).toHaveLength(1);
    expect(pre.body.pre[0]).toMatchObject({ questionId, order: 1 });

    const staff = await get(ctx, teacher, `/videos/${videoId}/quizzes`);
    expect(staff.body.pre[0].content.options.some((o: { isCorrect: boolean }) => o.isCorrect)).toBe(
      true,
    );
    const learnerView = await get(ctx, teacher, `/videos/${videoId}/quizzes?view=learner`);
    expect(learnerView.status).toBe(200);
    expect(JSON.stringify(learnerView.body)).not.toContain('isCorrect');
    expect(learnerView.body.pre[0]).toMatchObject({
      id: questionId,
      prompt: 'Is respect expected at work?',
    });
  });

  it('validates the body and the quiz kind; rejects unavailable questions with 422', async () => {
    const { ctx, teacher, videoId, questionId } = await setup();
    const badKind = await send(ctx, teacher, 'put', `/videos/${videoId}/quizzes/middle`, {
      questionIds: [],
    });
    expect(badKind.status).toBe(400);
    const extra = await send(ctx, teacher, 'put', `/videos/${videoId}/quizzes/pre`, {
      questionIds: [questionId],
      kind: 'PRE',
    });
    expect(extra.status).toBe(400);
    const dup = await send(ctx, teacher, 'put', `/videos/${videoId}/quizzes/post`, {
      questionIds: [questionId, questionId],
    });
    expect(dup.status).toBe(422);
    expect(dup.body.code).toBe('DUPLICATE_QUESTION');
    const unknown = await send(ctx, teacher, 'put', `/videos/${videoId}/quizzes/post`, {
      questionIds: ['0193a5b2-0000-7000-8000-000000000000'],
    });
    expect(unknown.status).toBe(422);
    expect(unknown.body.code).toBe('QUESTION_NOT_AVAILABLE');
  });

  it('a learner gets 404; a change without CSRF is refused', async () => {
    const { ctx, teacher, learner, videoId, questionId } = await setup();
    expect((await get(ctx, learner, `/videos/${videoId}/quizzes`)).status).toBe(404);
    const noCsrf = await send(
      ctx,
      teacher,
      'put',
      `/videos/${videoId}/quizzes/pre`,
      { questionIds: [questionId] },
      false,
    );
    expect(noCsrf.status).toBe(403);
  });
});
