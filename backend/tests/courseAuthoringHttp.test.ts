/**
 * SCRUM-17 course edit and archive over HTTP (MOCKED IdP, fake Redis, in-memory store; real
 * routing, guards, CSRF, strict validation, policies and RFC 9457 error mapping).
 */
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { buildAuthApp, login, type LoggedIn } from './support/authHarness.js';

type Ctx = ReturnType<typeof buildAuthApp>;

function send(ctx: Ctx, who: LoggedIn, method: 'post' | 'patch', path: string, body: object) {
  return request(ctx.app)
    [method](`/api/v1${path}`)
    .set('Cookie', who.cookie)
    .set('X-CSRF-Token', who.csrf)
    .send(body);
}

async function setup() {
  const ctx = buildAuthApp();
  const admin = await login(ctx, { subject: 'a', email: 'admin@uni.test', role: 'ADMIN' });
  const teacher = await login(ctx, { subject: 't', email: 'teacher@uni.test', role: 'TEACHER' });
  const teacher2 = await login(ctx, { subject: 't2', email: 't2@uni.test', role: 'TEACHER' });
  await send(ctx, admin, 'post', `/users/${teacher.userId}/entitlements`, {
    canCreateCourse: true,
    canPublishCourse: true,
    activate: true,
    reason: 'annual plan authorized',
  });
  const course = await send(ctx, teacher, 'post', '/courses', { title: 'Draft title' });
  return { ctx, teacher, teacher2, courseId: course.body.id as string };
}

describe('PATCH /courses/{courseId}', () => {
  it('edits title and description', async () => {
    const { ctx, teacher, courseId } = await setup();
    const res = await send(ctx, teacher, 'patch', `/courses/${courseId}`, {
      title: 'Respect at Work',
      description: 'Workplace conduct',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ title: 'Respect at Work', description: 'Workplace conduct' });
  });

  it('rejects server-owned fields and empty bodies (400)', async () => {
    const { ctx, teacher, teacher2, courseId } = await setup();
    for (const body of [
      {},
      { title: '' },
      { ownerId: teacher2.userId },
      { status: 'PUBLISHED' },
      { courseCode: 'NEW-CODE' },
    ]) {
      expect((await send(ctx, teacher, 'patch', `/courses/${courseId}`, body)).status).toBe(400);
    }
  });

  it('another Teacher gets 404', async () => {
    const { ctx, teacher2, courseId } = await setup();
    expect(
      (await send(ctx, teacher2, 'patch', `/courses/${courseId}`, { title: 'X' })).status,
    ).toBe(404);
  });
});

describe('POST /courses/{courseId}/archive', () => {
  it('archives with a reason; a second archive is 409; edits are then 403', async () => {
    const { ctx, teacher, courseId } = await setup();
    expect((await send(ctx, teacher, 'post', `/courses/${courseId}/archive`, {})).status).toBe(400);
    const res = await send(ctx, teacher, 'post', `/courses/${courseId}/archive`, {
      reason: 'replaced',
    });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ARCHIVED');
    const again = await send(ctx, teacher, 'post', `/courses/${courseId}/archive`, {
      reason: 'again',
    });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('COURSE_ARCHIVED');
    expect((await send(ctx, teacher, 'patch', `/courses/${courseId}`, { title: 'X' })).status).toBe(
      403,
    );
  });
});

describe('POST /courses/{courseId}/versions', () => {
  it('answers 409 DRAFT_EXISTS while the first draft is open; 201 after publishing', async () => {
    const { ctx, teacher, courseId } = await setup();
    const blocked = await send(ctx, teacher, 'post', `/courses/${courseId}/versions`, {});
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('DRAFT_EXISTS');
    const v1 = ctx.store.state.versions.find((v) => v.courseId === courseId)!;
    Object.assign(v1, {
      status: 'PUBLISHED',
      publishedAt: new Date(),
      contentHash: 'x'.repeat(64),
    });
    const created = await send(ctx, teacher, 'post', `/courses/${courseId}/versions`, {});
    expect(created.status).toBe(201);
    expect(created.headers.location).toBe(
      `/api/v1/courses/${courseId}/versions/${created.body.id}`,
    );
    expect(created.body).toMatchObject({ versionNumber: 2, status: 'DRAFT' });
  });
});
