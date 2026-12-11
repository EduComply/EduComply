/**
 * SCRUM-61 sensitive segment endpoints over HTTP (MOCKED IdP, fake Redis, in-memory store; real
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
    { title: 'Scenario', durationSeconds: 300 },
  );
  const videoId = v.body.id as string;
  return { ctx, teacher, learner, videoId };
}

describe('sensitive segment endpoints', () => {
  it('owner creates, lists, edits, submits, approves and deletes a segment', async () => {
    const { ctx, teacher, videoId } = await setup();
    const created = await send(ctx, teacher, 'post', `/videos/${videoId}/segments`, {
      startSeconds: 30,
      endSeconds: 45,
      warningText: 'Distressing scene',
    });
    expect(created.status).toBe(201);
    expect(created.headers.location).toBe(`/api/v1/segments/${created.body.id}`);
    expect(created.body).toMatchObject({ status: 'DRAFT', startSeconds: 30, endSeconds: 45 });
    const id = created.body.id as string;

    const list = await get(ctx, teacher, `/videos/${videoId}/segments`);
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);

    const patched = await send(ctx, teacher, 'patch', `/segments/${id}`, { endSeconds: 50 });
    expect(patched.body).toMatchObject({ endSeconds: 50, status: 'DRAFT' });

    const submitted = await send(ctx, teacher, 'post', `/segments/${id}/submit`);
    expect(submitted.body.status).toBe('SUBMITTED');

    const approved = await send(ctx, teacher, 'post', `/segments/${id}/review`, {
      decision: 'APPROVE',
    });
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ status: 'APPROVED', approvedById: teacher.userId });

    const deleted = await send(ctx, teacher, 'delete', `/segments/${id}`);
    expect(deleted.status).toBe(204);
    expect((await get(ctx, teacher, `/videos/${videoId}/segments`)).body.data).toEqual([]);
  });

  it('maps validation and rule errors to RFC 9457 problems', async () => {
    const { ctx, teacher, videoId } = await setup();
    const path = `/videos/${videoId}/segments`;
    const badRange = await send(ctx, teacher, 'post', path, {
      startSeconds: 50,
      endSeconds: 40,
      warningText: 'x',
    });
    expect(badRange.status).toBe(422);
    expect(badRange.body.code).toBe('INVALID_SEGMENT_RANGE');

    const outside = await send(ctx, teacher, 'post', path, {
      startSeconds: 290,
      endSeconds: 310,
      warningText: 'x',
    });
    expect(outside.body.code).toBe('SEGMENT_OUTSIDE_VIDEO');

    const first = await send(ctx, teacher, 'post', path, {
      startSeconds: 0,
      endSeconds: 20,
      warningText: 'x',
    });
    const overlap = await send(ctx, teacher, 'post', path, {
      startSeconds: 10,
      endSeconds: 30,
      warningText: 'x',
    });
    expect(overlap.status).toBe(409);
    expect(overlap.body.code).toBe('SEGMENT_OVERLAP');

    // Strict bodies: the status cannot be set directly; text must not be blank.
    const status = await send(ctx, teacher, 'post', path, {
      startSeconds: 40,
      endSeconds: 50,
      warningText: 'x',
      status: 'APPROVED',
    });
    expect(status.status).toBe(400);
    const blank = await send(ctx, teacher, 'post', path, {
      startSeconds: 40,
      endSeconds: 50,
      warningText: '   ',
    });
    expect(blank.status).toBe(400);
    const badDecision = await send(ctx, teacher, 'post', `/segments/${first.body.id}/review`, {
      decision: 'MAYBE',
    });
    expect(badDecision.status).toBe(400);
  });

  it('a learner gets 404; a write without CSRF is refused', async () => {
    const { ctx, teacher, learner, videoId } = await setup();
    expect((await get(ctx, learner, `/videos/${videoId}/segments`)).status).toBe(404);
    const noCsrf = await send(
      ctx,
      teacher,
      'post',
      `/videos/${videoId}/segments`,
      { startSeconds: 1, endSeconds: 2, warningText: 'x' },
      false,
    );
    expect(noCsrf.status).toBe(403);
  });
});
