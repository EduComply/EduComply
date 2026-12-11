/**
 * SCRUM-17 video lesson endpoints over HTTP (MOCKED IdP, fake Redis, in-memory store; real
 * routing, guards, CSRF, strict validation, policies and RFC 9457 error mapping).
 */
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { buildAuthApp, login, type LoggedIn } from './support/authHarness.js';

async function setup() {
  const ctx = buildAuthApp();
  const admin = await login(ctx, { subject: 'a', email: 'admin@uni.test', role: 'ADMIN' });
  const teacher = await login(ctx, { subject: 't', email: 'teacher@uni.test', role: 'TEACHER' });
  const creator = await login(ctx, {
    subject: 'c',
    email: 'creator@uni.test',
    role: 'COURSE_CREATOR',
  });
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
  const m1 = await send(
    ctx,
    teacher,
    'post',
    `/courses/${courseId}/versions/${versionId}/modules`,
    {
      title: 'Module 1',
    },
  );
  const base = `/courses/${courseId}/versions/${versionId}/modules/${m1.body.id as string}/videos`;
  return { ctx, admin, teacher, creator, learner, courseId, versionId, base };
}
type Ctx = ReturnType<typeof buildAuthApp>;

const get = (ctx: Ctx, who: LoggedIn | null, path: string) => {
  const r = request(ctx.app).get(`/api/v1${path}`);
  return who ? r.set('Cookie', who.cookie) : r;
};
function send(
  ctx: Ctx,
  who: LoggedIn,
  method: 'post' | 'patch' | 'put' | 'delete',
  path: string,
  body?: object,
  csrf = true,
) {
  let r = request(ctx.app)[method](`/api/v1${path}`).set('Cookie', who.cookie);
  if (csrf) r = r.set('X-CSRF-Token', who.csrf);
  return body ? r.send(body) : r;
}

describe('video lesson endpoints', () => {
  it('owner adds, lists, edits, reorders and deletes lessons', async () => {
    const { ctx, teacher, base, courseId, versionId } = await setup();
    const a = await send(ctx, teacher, 'post', base, { title: 'Intro', durationSeconds: 90 });
    expect(a.status).toBe(201);
    expect(a.headers.location).toBe(`/api/v1/videos/${a.body.id}`);
    expect(a.body).toMatchObject({ title: 'Intro', sequenceOrder: 1, requiredWatchPercent: 100 });
    const b = await send(ctx, teacher, 'post', base, {
      title: 'Signs',
      storageKey: 'videos/signs.mp4',
    });
    expect(b.body.sequenceOrder).toBe(2);

    const list = await get(ctx, teacher, base);
    expect(list.body.data.map((v: { title: string }) => v.title)).toEqual(['Intro', 'Signs']);

    const version = await get(ctx, teacher, `/courses/${courseId}/versions/${versionId}`);
    expect(version.body.modules[0].videos).toHaveLength(2);

    const patched = await send(ctx, teacher, 'patch', `/videos/${a.body.id}`, {
      title: 'Introduction',
      requiredWatchPercent: 80,
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ title: 'Introduction', requiredWatchPercent: 80 });

    const order = await send(ctx, teacher, 'put', `${base}/order`, {
      videoIds: [b.body.id, a.body.id],
    });
    expect(order.status).toBe(200);
    expect(order.body.data.map((v: { id: string }) => v.id)).toEqual([b.body.id, a.body.id]);

    expect((await send(ctx, teacher, 'delete', `/videos/${b.body.id}`)).status).toBe(204);
    expect((await get(ctx, teacher, `/videos/${b.body.id}`)).status).toBe(404);
    expect((await get(ctx, teacher, `/videos/${a.body.id}`)).body.sequenceOrder).toBe(1);
  });

  it('validates strictly: server-owned fields and bad values are 400', async () => {
    const { ctx, teacher, base } = await setup();
    for (const body of [
      {},
      { title: '   ' },
      { title: 'A', sequenceOrder: 3 },
      { title: 'A', createdById: teacher.userId },
      { title: 'A', moduleId: '0190f0a0-0000-7000-8000-000000000001' },
      { title: 'A', durationSeconds: 0 },
      { title: 'A', durationSeconds: 1.5 },
      { title: 'A', requiredWatchPercent: 101 },
      { title: 'A', storageKey: '' },
    ]) {
      expect((await send(ctx, teacher, 'post', base, body)).status).toBe(400);
    }
    const v = await send(ctx, teacher, 'post', base, { title: 'A' });
    expect((await send(ctx, teacher, 'patch', `/videos/${v.body.id}`, {})).status).toBe(400);
    expect(
      (await send(ctx, teacher, 'put', `${base}/order`, { videoIds: ['not-a-uuid'] })).status,
    ).toBe(400);
  });

  it('state changes need the CSRF token; requests without a session are 401', async () => {
    const { ctx, teacher, base } = await setup();
    expect((await send(ctx, teacher, 'post', base, { title: 'A' }, false)).status).toBe(403);
    expect((await get(ctx, null, base)).status).toBe(401);
  });

  it('a published version answers 409 VERSION_NOT_EDITABLE', async () => {
    const { ctx, teacher, base, versionId } = await setup();
    const v = await send(ctx, teacher, 'post', base, { title: 'A' });
    ctx.store.state.versions.find((x) => x.id === versionId)!.status = 'PUBLISHED';
    const res = await send(ctx, teacher, 'patch', `/videos/${v.body.id}`, { title: 'B' });
    expect(res.status).toBe(409);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body.code).toBe('VERSION_NOT_EDITABLE');
  });

  it('Learners, Admins and Creators without a grant get 404', async () => {
    const { ctx, admin, creator, learner, teacher, base } = await setup();
    const v = await send(ctx, teacher, 'post', base, { title: 'A' });
    for (const who of [admin, creator, learner]) {
      expect((await get(ctx, who, base)).status).toBe(404);
      expect((await get(ctx, who, `/videos/${v.body.id}`)).status).toBe(404);
      expect((await send(ctx, who, 'post', base, { title: 'X' })).status).toBe(404);
    }
  });
});
