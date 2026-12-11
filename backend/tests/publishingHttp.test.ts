/**
 * SCRUM-58 publish endpoints over HTTP (MOCKED IdP, fake Redis, in-memory store; real routing,
 * guards, CSRF, policies and RFC 9457 error mapping).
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
  method: 'post' | 'patch',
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
  const base = `/courses/${courseId}/versions/${versionId}`;
  return { ctx, teacher, learner, courseId, versionId, base };
}

describe('publish endpoints', () => {
  it('lists blockers, then publishes once they are fixed', async () => {
    const { ctx, teacher, courseId, versionId, base } = await setup();
    const empty = await get(ctx, teacher, `${base}/publish-check`);
    expect(empty.status).toBe(200);
    expect(empty.body).toMatchObject({ ready: false, blockers: [{ code: 'NO_MODULES' }] });

    const m = await send(ctx, teacher, 'post', `${base}/modules`, { title: 'Module 1' });
    const lesson = await send(ctx, teacher, 'post', `${base}/modules/${m.body.id}/videos`, {
      title: 'Intro',
    });

    const blocked = await send(ctx, teacher, 'post', `${base}/publish`);
    expect(blocked.status).toBe(422);
    expect(blocked.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(blocked.body.code).toBe('PUBLISH_BLOCKED');
    expect(blocked.body.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: `video:${lesson.body.id}` })]),
    );

    await send(ctx, teacher, 'patch', `/videos/${lesson.body.id}`, {
      storageKey: 'videos/intro.mp4',
      durationSeconds: 90,
    });
    const published = await send(ctx, teacher, 'post', `${base}/publish`);
    expect(published.status).toBe(200);
    expect(published.body).toMatchObject({ id: versionId, status: 'PUBLISHED' });
    expect(published.body.contentHash).toMatch(/^[0-9a-f]{64}$/);

    const course = await get(ctx, teacher, `/courses/${courseId}`);
    expect(course.body.status).toBe('PUBLISHED');

    const again = await send(ctx, teacher, 'post', `${base}/publish`);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('VERSION_NOT_EDITABLE');
  });

  it('a learner gets 404; publishing without CSRF is refused', async () => {
    const { ctx, teacher, learner, base } = await setup();
    expect((await get(ctx, learner, `${base}/publish-check`)).status).toBe(404);
    expect((await send(ctx, learner, 'post', `${base}/publish`)).status).toBe(404);
    expect((await send(ctx, teacher, 'post', `${base}/publish`, undefined, false)).status).toBe(
      403,
    );
  });
});
