/**
 * Phase 1 — four roles, account status and session enforcement (MOCKED IdP, fake Redis,
 * in-memory users with the same rules as PrismaUserAdmin; real HTTP stack). The PostgreSQL
 * implementation, including concurrent last-admin protection, is covered in tests/db.
 */
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { buildAuthApp, login, PORTAL } from './support/authHarness.js';

const people = {
  admin: { subject: 'sub-admin', email: 'admin@uni.test', role: 'ADMIN' as const },
  admin2: { subject: 'sub-admin2', email: 'admin2@uni.test', role: 'ADMIN' as const },
  teacher: { subject: 'sub-teacher', email: 'teacher@uni.test', role: 'TEACHER' as const },
  creator: {
    subject: 'sub-creator',
    email: 'creator@uni.test',
    role: 'COURSE_CREATOR' as const,
  },
  learner: { subject: 'sub-learner', email: 'learner@uni.test' },
};

async function setup() {
  const ctx = buildAuthApp();
  const admin = await login(ctx, people.admin);
  const teacher = await login(ctx, people.teacher);
  const creator = await login(ctx, people.creator);
  const learner = await login(ctx, people.learner);
  return { ctx, admin, teacher, creator, learner };
}

const me = (ctx: Awaited<ReturnType<typeof setup>>['ctx'], cookie: string) =>
  request(ctx.app).get('/api/v1/me').set('Cookie', cookie);

const patch = (
  ctx: Awaited<ReturnType<typeof setup>>['ctx'],
  who: { cookie: string; csrf: string },
  path: string,
  body: unknown,
) =>
  request(ctx.app)
    .patch(`/api/v1${path}`)
    .set('Cookie', who.cookie)
    .set('X-CSRF-Token', who.csrf)
    .send(body as object);

describe('four-role sign-in and portals', () => {
  it('every role signs in and GET /me reports only its own portal and home page', async () => {
    const { ctx, admin, teacher, creator, learner } = await setup();
    const expected = [
      [admin, 'ADMIN', 'admin'],
      [teacher, 'TEACHER', 'teacher'],
      [creator, 'COURSE_CREATOR', 'creator'],
      [learner, 'LEARNER', 'learner'],
    ] as const;
    for (const [who, role, portal] of expected) {
      const res = await me(ctx, who.cookie);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        roles: [role],
        portals: [portal],
        homePath: `/${portal}/dashboard`,
      });
    }
  });

  it('a signed-in Teacher returning to the callback lands on /teacher/dashboard', async () => {
    const ctx = buildAuthApp();
    ctx.users.addUser(people.teacher.email, 'TEACHER');
    const start = await request(ctx.app).get('/api/v1/auth/login');
    const state = new URL(start.headers.location!).searchParams.get('state')!;
    const code = ctx.idp.issueCode(state, { ...people.teacher, name: 'Teacher' });
    const res = await request(ctx.app)
      .get('/api/v1/auth/oidc/callback')
      .query({ code, state })
      .set('Cookie', `ec_login=${state}`);
    expect(res.headers.location).toBe(`${PORTAL}/teacher/dashboard`);
  });

  it('Teacher, Course Creator and Learner cannot use Admin APIs (403)', async () => {
    const { ctx, teacher, creator, learner } = await setup();
    for (const who of [teacher, creator, learner]) {
      for (const path of ['/api/v1/users', '/api/v1/roles', '/api/v1/audit-events']) {
        const res = await request(ctx.app).get(path).set('Cookie', who.cookie);
        expect(res.status).toBe(403);
      }
    }
  });

  it('unauthenticated requests to the new endpoints are rejected with 401', async () => {
    const { ctx, learner } = await setup();
    expect((await request(ctx.app).get('/api/v1/roles')).status).toBe(401);
    const res = await request(ctx.app)
      .patch(`/api/v1/users/${learner.userId}/status`)
      .send({ isActive: false, reason: 'anonymous attempt' });
    expect(res.status).toBe(401);
  });
});

describe('Admin role management (four roles)', () => {
  it('lists the role catalogue: four assignable roles, REVIEWER legacy', async () => {
    const { ctx, admin } = await setup();
    const res = await request(ctx.app).get('/api/v1/roles').set('Cookie', admin.cookie);
    expect(res.status).toBe(200);
    expect(res.body.data.filter((r: { assignable: boolean }) => r.assignable)).toHaveLength(4);
    expect(res.body.data.find((r: { name: string }) => r.name === 'REVIEWER')).toMatchObject({
      assignable: false,
      legacy: true,
    });
  });

  it.each(['ADMIN', 'TEACHER', 'COURSE_CREATOR', 'LEARNER'] as const)(
    'assigns %s and the next request is authorized with the new role',
    async (role) => {
      const { ctx, admin, learner, teacher } = await setup();
      const target = role === 'LEARNER' ? teacher : learner;
      const res = await patch(ctx, admin, `/users/${target.userId}/roles`, {
        roles: [role],
        reason: `promote to ${role}`,
      });
      expect(res.status).toBe(200);
      expect(res.body.roles).toEqual([role]);
      // Same session cookie: the role is re-read from the user store on every request.
      const after = await me(ctx, target.cookie);
      expect(after.body.roles).toEqual([role]);
      const portal = { ADMIN: 'admin', TEACHER: 'teacher', COURSE_CREATOR: 'creator' }[
        role as 'ADMIN'
      ];
      expect(after.body.homePath).toBe(`/${portal ?? 'learner'}/dashboard`);
    },
  );

  it('a demoted Admin loses Admin APIs on the very next request (no stale session)', async () => {
    const { ctx, admin } = await setup();
    const admin2 = await login(ctx, people.admin2);
    expect((await request(ctx.app).get('/api/v1/users').set('Cookie', admin2.cookie)).status).toBe(
      200,
    );
    await patch(ctx, admin, `/users/${admin2.userId}/roles`, {
      roles: ['LEARNER'],
      reason: 'no longer an administrator',
    }).expect(200);
    expect((await request(ctx.app).get('/api/v1/users').set('Cookie', admin2.cookie)).status).toBe(
      403,
    );
  });

  it('identity synchronization never restores a revoked role', async () => {
    const { ctx, admin, teacher } = await setup();
    await patch(ctx, admin, `/users/${teacher.userId}/roles`, {
      roles: ['LEARNER'],
      reason: 'teaching contract ended',
    }).expect(200);
    const again = await login(ctx, {
      subject: people.teacher.subject,
      email: people.teacher.email,
    });
    expect((await me(ctx, again.cookie)).body.roles).toEqual(['LEARNER']);
  });

  it('Teachers and Course Creators cannot change roles (vertical escalation)', async () => {
    const { ctx, teacher, creator, learner } = await setup();
    for (const who of [teacher, creator]) {
      const res = await patch(ctx, who, `/users/${who.userId}/roles`, {
        roles: ['ADMIN'],
        reason: 'escalation attempt',
      });
      expect(res.status).toBe(403);
      const other = await patch(ctx, who, `/users/${learner.userId}/roles`, {
        roles: ['TEACHER'],
        reason: 'escalation attempt',
      });
      expect(other.status).toBe(403);
    }
    expect(ctx.users.users.get(teacher.userId)!.role).toBe('TEACHER');
    expect(ctx.users.users.get(learner.userId)!.role).toBe('LEARNER');
  });

  it('of two Admins demoting each other, the second request is refused', async () => {
    const { ctx, admin } = await setup();
    const admin2 = await login(ctx, people.admin2);
    await patch(ctx, admin, `/users/${admin2.userId}/roles`, {
      roles: ['TEACHER'],
      reason: 'moved to teaching',
    }).expect(200);
    // admin2's session is re-authorized from the store: it is no longer an Admin.
    const back = await patch(ctx, admin2, `/users/${admin.userId}/roles`, {
      roles: ['LEARNER'],
      reason: 'retaliation',
    });
    expect(back.status).toBe(403);
    expect(ctx.users.users.get(admin.userId)!.role).toBe('ADMIN');
  });

  it('the service refuses to demote or deactivate the last active Admin', async () => {
    const { ctx, admin } = await setup();
    // Actor outside the store (e.g. a concurrent request that already lost its rights): the
    // rule is enforced by the service, not only by the self-change check.
    const ghost = { ...ctx.users.users.get(admin.userId)!, id: 'ghost-admin' };
    await expect(
      ctx.users.changeRole({
        actor: ghost,
        userId: admin.userId,
        role: 'LEARNER',
        reason: 'x',
        ctx: {},
      }),
    ).rejects.toMatchObject({ reason: 'LAST_ADMIN' });
    await expect(
      ctx.users.changeStatus({
        actor: ghost,
        userId: admin.userId,
        isActive: false,
        reason: 'x',
        ctx: {},
      }),
    ).rejects.toMatchObject({ reason: 'LAST_ADMIN_DEACTIVATION' });
  });
});

describe('account activation and deactivation', () => {
  it('deactivation ends the user’s existing session on the next request and blocks sign-in', async () => {
    const { ctx, admin, teacher } = await setup();
    const res = await patch(ctx, admin, `/users/${teacher.userId}/status`, {
      isActive: false,
      reason: 'contract ended',
    });
    expect(res.status).toBe(200);
    expect(res.body.isActive).toBe(false);
    expect((await me(ctx, teacher.cookie)).status).toBe(401);
    await expect(
      login(ctx, { subject: people.teacher.subject, email: people.teacher.email }),
    ).rejects.toThrow(/callback failed/);
    expect(ctx.users.audit.at(-1)?.action).toBe('auth.login_denied');
    expect(ctx.users.audit.some((e) => e.action === 'user.deactivated')).toBe(true);
  });

  it('reactivation restores sign-in with the role the account already had', async () => {
    const { ctx, admin, creator } = await setup();
    await patch(ctx, admin, `/users/${creator.userId}/status`, {
      isActive: false,
      reason: 'temporary suspension',
    }).expect(200);
    await patch(ctx, admin, `/users/${creator.userId}/status`, {
      isActive: true,
      reason: 'suspension lifted',
    }).expect(200);
    const again = await login(ctx, {
      subject: people.creator.subject,
      email: people.creator.email,
    });
    expect((await me(ctx, again.cookie)).body.roles).toEqual(['COURSE_CREATOR']);
    expect(ctx.users.audit.some((e) => e.action === 'user.activated')).toBe(true);
  });

  it('an Admin cannot deactivate themselves', async () => {
    const { ctx, admin } = await setup();
    const self = await patch(ctx, admin, `/users/${admin.userId}/status`, {
      isActive: false,
      reason: 'self deactivation',
    });
    expect(self.status).toBe(409);
    expect(self.body.code).toBe('SELF_DEACTIVATION');
    expect(ctx.users.users.get(admin.userId)!.isActive).toBe(true);
  });

  it('non-Admins cannot change account status; body is validated; CSRF is required', async () => {
    const { ctx, admin, teacher, learner } = await setup();
    const forbidden = await patch(ctx, teacher, `/users/${learner.userId}/status`, {
      isActive: false,
      reason: 'not my job',
    });
    expect(forbidden.status).toBe(403);

    const invalid = await patch(ctx, admin, `/users/${learner.userId}/status`, {
      isActive: 'no',
      reason: 'x',
      extra: 1,
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.code).toBe('VALIDATION_FAILED');

    const noCsrf = await request(ctx.app)
      .patch(`/api/v1/users/${learner.userId}/status`)
      .set('Cookie', admin.cookie)
      .send({ isActive: false, reason: 'missing token' });
    expect(noCsrf.status).toBe(403);
    expect(noCsrf.body.code).toBe('CSRF_INVALID');
    expect(ctx.users.users.get(learner.userId)!.isActive).toBe(true);
  });

  it('filters users by status', async () => {
    const { ctx, admin, learner } = await setup();
    await patch(ctx, admin, `/users/${learner.userId}/status`, {
      isActive: false,
      reason: 'graduated',
    }).expect(200);
    const res = await request(ctx.app)
      .get('/api/v1/users?status=inactive')
      .set('Cookie', admin.cookie);
    expect(res.body.data.map((u: { id: string }) => u.id)).toEqual([learner.userId]);
  });
});
