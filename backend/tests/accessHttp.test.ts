/**
 * Phase 2 HTTP layer (MOCKED IdP, fake Redis, in-memory users and access store; real routing,
 * guards, CSRF, validation, policies and RFC 9457 error mapping).
 */
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { buildAuthApp, login, type LoggedIn } from './support/authHarness.js';

async function setup() {
  const ctx = buildAuthApp();
  const admin = await login(ctx, { subject: 'a', email: 'admin@uni.test', role: 'ADMIN' });
  const teacher = await login(ctx, { subject: 't', email: 'teacher@uni.test', role: 'TEACHER' });
  const teacher2 = await login(ctx, { subject: 't2', email: 'teacher2@uni.test', role: 'TEACHER' });
  const creator = await login(ctx, {
    subject: 'c',
    email: 'creator@uni.test',
    role: 'COURSE_CREATOR',
  });
  const learner = await login(ctx, { subject: 'l', email: 'learner@uni.test' });
  return { ctx, admin, teacher, teacher2, creator, learner };
}
type Ctx = Awaited<ReturnType<typeof setup>>['ctx'];

const get = (ctx: Ctx, who: LoggedIn | null, path: string) => {
  const r = request(ctx.app).get(`/api/v1${path}`);
  return who ? r.set('Cookie', who.cookie) : r;
};
const send = (ctx: Ctx, who: LoggedIn, method: 'post' | 'patch', path: string, body: object) =>
  request(ctx.app)
    [method](`/api/v1${path}`)
    .set('Cookie', who.cookie)
    .set('X-CSRF-Token', who.csrf)
    .send(body);

const entitle = (ctx: Ctx, admin: LoggedIn, who: LoggedIn, extra: object = {}) =>
  send(ctx, admin, 'post', `/users/${who.userId}/entitlements`, {
    canCreateCourse: true,
    canPublishCourse: true,
    activate: true,
    reason: 'annual plan authorized',
    ...extra,
  });

describe('authentication and role gates on Phase 2 endpoints', () => {
  it('every new endpoint answers 401 without a session', async () => {
    const { ctx } = await setup();
    for (const path of [
      '/me/permissions',
      '/me/entitlements',
      '/entitlements',
      '/courses',
      '/course-creators',
      '/me/creator-permissions',
    ]) {
      expect((await get(ctx, null, path)).status).toBe(401);
    }
  });

  it('Learners cannot reach Admin, Teacher or Creator APIs', async () => {
    const { ctx, learner, teacher } = await setup();
    expect((await get(ctx, learner, '/entitlements')).status).toBe(403);
    expect((await get(ctx, learner, '/courses')).status).toBe(403);
    expect((await get(ctx, learner, '/course-creators')).status).toBe(403);
    const grant = await entitle(ctx, learner, teacher);
    expect(grant.status).toBe(403);
    const create = await send(ctx, learner, 'post', '/courses', { title: 'Learner course' });
    expect(create.status).toBe(403);
  });

  it('GET /me/permissions reports the effective entitlement computed on the server', async () => {
    const { ctx, admin, teacher } = await setup();
    const before = await get(ctx, teacher, '/me/permissions');
    expect(before.body).toMatchObject({
      role: 'TEACHER',
      entitlement: { status: 'NONE', effective: false },
    });
    expect(before.body.capabilities).not.toContain('course.create');
    await entitle(ctx, admin, teacher).expect(201);
    const after = await get(ctx, teacher, '/me/permissions');
    expect(after.body.entitlement).toMatchObject({ status: 'ACTIVE', effective: true });
    expect(after.body.capabilities).toContain('course.create');
  });
});

describe('Admin entitlement management', () => {
  it('authorizes, lists and revokes with CSRF; Teachers cannot', async () => {
    const { ctx, admin, teacher, creator } = await setup();
    const created = await entitle(ctx, admin, creator);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ status: 'ACTIVE', source: 'ADMIN_AUTHORIZATION' });

    expect((await get(ctx, admin, `/users/${creator.userId}/entitlements`)).body.data).toHaveLength(
      1,
    );
    expect((await get(ctx, admin, '/entitlements?status=ACTIVE')).body.data).toHaveLength(1);

    const teacherRevoke = await send(
      ctx,
      teacher,
      'post',
      `/entitlements/${created.body.id}/revoke`,
      {
        reason: 'not allowed',
      },
    );
    expect(teacherRevoke.status).toBe(403);

    const noCsrf = await request(ctx.app)
      .post(`/api/v1/entitlements/${created.body.id}/revoke`)
      .set('Cookie', admin.cookie)
      .send({ reason: 'missing token' });
    expect(noCsrf.status).toBe(403);
    expect(noCsrf.body.code).toBe('CSRF_INVALID');

    const revoked = await send(ctx, admin, 'post', `/entitlements/${created.body.id}/revoke`, {
      reason: 'refund',
    });
    expect(revoked.body).toMatchObject({ status: 'REVOKED', effective: false });
  });

  it('validates the body strictly and returns Problem Details', async () => {
    const { ctx, admin, teacher, learner } = await setup();
    const bad = await send(ctx, admin, 'post', `/users/${teacher.userId}/entitlements`, {
      canCreateCourse: true,
      canPublishCourse: true,
      activate: true,
      reason: 'x',
      paymentVerified: true,
    });
    expect(bad.status).toBe(400);
    expect(bad.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(bad.body.code).toBe('VALIDATION_FAILED');

    const ineligible = await entitle(ctx, admin, learner);
    expect(ineligible.status).toBe(422);
    expect(ineligible.body.code).toBe('ENTITLEMENT_NOT_ELIGIBLE');

    await entitle(ctx, admin, teacher).expect(201);
    const duplicate = await entitle(ctx, admin, teacher);
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.code).toBe('ENTITLEMENT_EXISTS');
  });
});

describe('courses and delegation over HTTP', () => {
  async function teacherCourse(ctx: Ctx, admin: LoggedIn, teacher: LoggedIn) {
    await entitle(ctx, admin, teacher).expect(201);
    const course = await send(ctx, teacher, 'post', '/courses', { title: 'Respect at Work' });
    expect(course.status).toBe(201);
    const versionId = course.body.draftVersionId as string;
    const m1 = await send(
      ctx,
      teacher,
      'post',
      `/courses/${course.body.id}/versions/${versionId}/modules`,
      {
        title: 'Understanding respect',
      },
    );
    const m2 = await send(
      ctx,
      teacher,
      'post',
      `/courses/${course.body.id}/versions/${versionId}/modules`,
      {
        title: 'In practice',
      },
    );
    return {
      courseId: course.body.id as string,
      versionId,
      m1: m1.body.id as string,
      m2: m2.body.id as string,
    };
  }

  it('course creation needs an entitlement and never accepts an owner from the request', async () => {
    const { ctx, admin, teacher, teacher2 } = await setup();
    const noEnt = await send(ctx, teacher, 'post', '/courses', { title: 'Too soon' });
    expect(noEnt.status).toBe(403);
    expect(noEnt.body.code).toBe('ENTITLEMENT_REQUIRED');

    await entitle(ctx, admin, teacher).expect(201);
    const impersonate = await send(ctx, teacher, 'post', '/courses', {
      title: 'Impersonation',
      ownerId: teacher2.userId,
    });
    expect(impersonate.status).toBe(400);

    const ok = await send(ctx, teacher, 'post', '/courses', { title: 'Mine' });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ ownerId: teacher.userId, createdById: teacher.userId });
    expect(ok.headers.location).toBe(`/api/v1/courses/${ok.body.id}`);
  });

  it('another Teacher gets 404 (not 403) for a course they do not own', async () => {
    const { ctx, admin, teacher, teacher2 } = await setup();
    const { courseId } = await teacherCourse(ctx, admin, teacher);
    const res = await get(ctx, teacher2, `/courses/${courseId}`);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NOT_FOUND');
    const perms = await get(ctx, teacher2, `/courses/${courseId}/creator-permissions`);
    expect(perms.status).toBe(404);
  });

  it('Teacher delegates selected modules; the creator sees only those; revocation applies next request', async () => {
    const { ctx, admin, teacher, creator } = await setup();
    const { courseId, versionId, m2 } = await teacherCourse(ctx, admin, teacher);

    const directory = await get(ctx, teacher, '/course-creators?q=creator');
    expect(directory.body.data).toEqual([
      { id: creator.userId, displayName: expect.any(String), email: 'creator@uni.test' },
    ]);

    const grant = await send(ctx, teacher, 'post', `/courses/${courseId}/creator-permissions`, {
      creatorId: creator.userId,
      scopeType: 'SELECTED_MODULES',
      courseVersionId: versionId,
      moduleIds: [m2],
      canView: true,
      canEditVideos: true,
      canEditQuizzes: false,
      canSubmit: true,
    });
    expect(grant.status).toBe(201);
    expect(grant.body.modules).toEqual([{ id: m2, title: 'In practice', sequenceOrder: 2 }]);

    const mine = await get(ctx, creator, '/me/creator-permissions');
    expect(mine.body.data.map((p: { courseId: string }) => p.courseId)).toEqual([courseId]);
    const version = await get(ctx, creator, `/courses/${courseId}/versions/${versionId}`);
    expect(version.body.modules.map((m: { id: string }) => m.id)).toEqual([m2]);
    expect(version.body.restricted).toBe(true);

    const revoke = await send(
      ctx,
      teacher,
      'post',
      `/creator-permissions/${grant.body.id}/revoke`,
      {
        reason: 'work finished',
      },
    );
    expect(revoke.body.status).toBe('REVOKED');
    expect((await get(ctx, creator, `/courses/${courseId}`)).status).toBe(404);
  });

  it('rejects grants with view disabled, cross-course modules and duplicate grants', async () => {
    const { ctx, admin, teacher, teacher2, creator } = await setup();
    const mine = await teacherCourse(ctx, admin, teacher);
    const other = await teacherCourse(ctx, admin, teacher2);
    const base = {
      creatorId: creator.userId,
      canView: true,
      canEditVideos: false,
      canEditQuizzes: true,
      canSubmit: false,
    };
    const noView = await send(
      ctx,
      teacher,
      'post',
      `/courses/${mine.courseId}/creator-permissions`,
      {
        ...base,
        canView: false,
        scopeType: 'ENTIRE_COURSE',
      },
    );
    expect(noView.status).toBe(400);

    const crossCourse = await send(
      ctx,
      teacher,
      'post',
      `/courses/${mine.courseId}/creator-permissions`,
      {
        ...base,
        scopeType: 'SELECTED_MODULES',
        courseVersionId: mine.versionId,
        moduleIds: [other.m1],
      },
    );
    expect(crossCourse.status).toBe(422);
    expect(crossCourse.body.code).toBe('INVALID_SCOPE');

    await send(ctx, teacher, 'post', `/courses/${mine.courseId}/creator-permissions`, {
      ...base,
      scopeType: 'ENTIRE_COURSE',
    }).expect(201);
    const dup = await send(ctx, teacher, 'post', `/courses/${mine.courseId}/creator-permissions`, {
      ...base,
      scopeType: 'ENTIRE_COURSE',
    });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('PERMISSION_EXISTS');
  });

  it('a delegated Course Creator cannot delegate, add modules or list the course’s grants', async () => {
    const { ctx, admin, teacher, creator } = await setup();
    const { courseId, versionId } = await teacherCourse(ctx, admin, teacher);
    await send(ctx, teacher, 'post', `/courses/${courseId}/creator-permissions`, {
      creatorId: creator.userId,
      scopeType: 'ENTIRE_COURSE',
      canView: true,
      canEditVideos: true,
      canEditQuizzes: true,
      canSubmit: true,
    }).expect(201);
    expect((await get(ctx, creator, `/courses/${courseId}`)).body.access.relation).toBe(
      'DELEGATED',
    );
    const addModule = await send(
      ctx,
      creator,
      'post',
      `/courses/${courseId}/versions/${versionId}/modules`,
      {
        title: 'Sneaky module',
      },
    );
    expect(addModule.status).toBe(403);
    expect((await get(ctx, creator, `/courses/${courseId}/creator-permissions`)).status).toBe(403);
  });

  it('demoting a Course Creator revokes their grants (audited) and re-promotion restores nothing', async () => {
    const { ctx, admin, teacher, creator } = await setup();
    const { courseId } = await teacherCourse(ctx, admin, teacher);
    await send(ctx, teacher, 'post', `/courses/${courseId}/creator-permissions`, {
      creatorId: creator.userId,
      scopeType: 'ENTIRE_COURSE',
      canView: true,
      canEditVideos: false,
      canEditQuizzes: false,
      canSubmit: false,
    }).expect(201);
    await send(ctx, admin, 'patch', `/users/${creator.userId}/roles`, {
      roles: ['LEARNER'],
      reason: 'moved to learner',
    }).expect(200);
    await send(ctx, admin, 'patch', `/users/${creator.userId}/roles`, {
      roles: ['COURSE_CREATOR'],
      reason: 'back again',
    }).expect(200);
    expect((await get(ctx, creator, `/courses/${courseId}`)).status).toBe(404);
    expect(ctx.store.state.audit.some((a) => a.action === 'creator_permission.revoked')).toBe(true);
  });
});
