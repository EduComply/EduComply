/**
 * SCRUM-60 checkpoint endpoints over HTTP (MOCKED IdP, fake Redis, in-memory stores; real
 * routing, guards, CSRF, strict validation, policies and RFC 9457 error mapping).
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
  method: 'post' | 'patch' | 'delete',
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
    { title: 'Intro', durationSeconds: 300 },
  );
  const bank = await send(ctx, teacher, 'post', `/courses/${courseId}/question-banks`, {
    name: 'Main bank',
  });
  const question = await send(
    ctx,
    teacher,
    'post',
    `/courses/${courseId}/question-banks/${bank.body.id as string}/questions`,
    { type: 'TRUE_FALSE', prompt: 'Is this respectful?', difficulty: 'EASY', correctAnswer: false },
  );
  const base = `/videos/${v.body.id as string}/checkpoints`;
  return { ctx, teacher, learner, base, questionId: question.body.id as string };
}

describe('checkpoint endpoints', () => {
  it('adds, lists, moves and deletes a checkpoint', async () => {
    const { ctx, teacher, base, questionId } = await setup();
    const created = await send(ctx, teacher, 'post', base, {
      timestampSeconds: 150,
      replayFromSeconds: 130,
      questionId,
    });
    expect(created.status).toBe(201);
    expect(created.headers.location).toBe(`/api/v1${base}/${created.body.id}`);
    expect(created.body).toMatchObject({ timestampSeconds: 150, replayFromSeconds: 130 });
    expect(created.body.question.content.prompt).toBe('Is this respectful?');

    const list = await get(ctx, teacher, base);
    expect(list.body.data).toHaveLength(1);

    const moved = await send(ctx, teacher, 'patch', `${base}/${created.body.id}`, {
      timestampSeconds: 200,
      replayFromSeconds: 180,
    });
    expect(moved.status).toBe(200);
    expect(moved.body.timestampSeconds).toBe(200);

    expect((await send(ctx, teacher, 'delete', `${base}/${created.body.id}`)).status).toBe(204);
    expect((await get(ctx, teacher, base)).body.data).toEqual([]);
  });

  it('maps validation and rule errors to RFC 9457 problems', async () => {
    const { ctx, teacher, base, questionId } = await setup();
    const badTimes = await send(ctx, teacher, 'post', base, {
      timestampSeconds: 100,
      replayFromSeconds: 120,
      questionId,
    });
    expect(badTimes.status).toBe(422);
    expect(badTimes.body.code).toBe('INVALID_CHECKPOINT_TIME');
    const outside = await send(ctx, teacher, 'post', base, {
      timestampSeconds: 400,
      replayFromSeconds: 380,
      questionId,
    });
    expect(outside.body.code).toBe('CHECKPOINT_OUTSIDE_VIDEO');
    await send(ctx, teacher, 'post', base, {
      timestampSeconds: 60,
      replayFromSeconds: 40,
      questionId,
    });
    const taken = await send(ctx, teacher, 'post', base, {
      timestampSeconds: 60,
      replayFromSeconds: 10,
      questionId,
    });
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe('CHECKPOINT_TIME_TAKEN');
    const strict = await send(ctx, teacher, 'post', base, {
      timestampSeconds: 90,
      replayFromSeconds: 80,
      questionId,
      videoId: 'x',
    });
    expect(strict.status).toBe(400);
    const fractional = await send(ctx, teacher, 'post', base, {
      timestampSeconds: 90.5,
      replayFromSeconds: 80,
      questionId,
    });
    expect(fractional.status).toBe(400);
  });

  it('a learner gets 404; a change without CSRF is refused', async () => {
    const { ctx, teacher, learner, base, questionId } = await setup();
    expect((await get(ctx, learner, base)).status).toBe(404);
    const noCsrf = await send(
      ctx,
      teacher,
      'post',
      base,
      { timestampSeconds: 60, replayFromSeconds: 40, questionId },
      false,
    );
    expect(noCsrf.status).toBe(403);
  });
});
