/**
 * SCRUM-20 learner assignment, My Courses and notifications through the HTTP layer (MOCKED
 * IdP, fake Redis, in-memory users, access and enrolment stores; real routing, guards, CSRF,
 * validation, policies and RFC 9457 errors). Publishing (SCRUM-58) is simulated with the
 * store's publishVersion helper.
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
  const learners = [
    await login(ctx, { subject: 'l1', email: 'ann@uni.test' }),
    await login(ctx, { subject: 'l2', email: 'ben@uni.test' }),
    await login(ctx, { subject: 'l3', email: 'cat@uni.test' }),
  ] as const;
  return { ctx, admin, teacher, teacher2, creator, learners };
}
type Ctx = Awaited<ReturnType<typeof setup>>['ctx'];

const get = (ctx: Ctx, who: LoggedIn, path: string) =>
  request(ctx.app).get(`/api/v1${path}`).set('Cookie', who.cookie);
const post = (ctx: Ctx, who: LoggedIn, path: string, body: object = {}) =>
  request(ctx.app)
    .post(`/api/v1${path}`)
    .set('Cookie', who.cookie)
    .set('X-CSRF-Token', who.csrf)
    .send(body);

const entitle = (ctx: Ctx, admin: LoggedIn, who: LoggedIn) =>
  post(ctx, admin, `/users/${who.userId}/entitlements`, {
    canCreateCourse: true,
    canPublishCourse: true,
    activate: true,
    reason: 'annual plan authorized',
  }).expect(201);

/** Entitled owner with a course; published unless `publish` is false. */
async function ownedCourse(
  ctx: Ctx,
  admin: LoggedIn,
  owner: LoggedIn,
  { title = 'Fire Safety', publish = true } = {},
) {
  await entitle(ctx, admin, owner);
  const course = await post(ctx, owner, '/courses', { title }).expect(201);
  const versionId = course.body.draftVersionId as string;
  if (publish) ctx.store.publishVersion(versionId);
  return { courseId: course.body.id as string, versionId };
}

const assign = (ctx: Ctx, who: LoggedIn, courseId: string, learners: readonly LoggedIn[]) =>
  post(ctx, who, `/courses/${courseId}/assignments`, {
    learnerIds: learners.map((l) => l.userId),
  });

describe('assigning a published course', () => {
  it('assigns one learner: enrolment pinned to the published version, notification, audit', async () => {
    const { ctx, admin, teacher, learners } = await setup();
    const { courseId, versionId } = await ownedCourse(ctx, admin, teacher);
    const [ann] = learners;

    const res = await assign(ctx, teacher, courseId, [ann]);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      courseId,
      courseVersion: { id: versionId, versionNumber: 1 },
      assigned: [
        {
          enrolmentId: expect.any(String),
          learner: { id: ann.userId, email: 'ann@uni.test' },
          notificationId: expect.any(String),
        },
      ],
      alreadyAssigned: [],
    });

    // My Courses: no acceptance step.
    const mine = await get(ctx, ann, '/me/courses');
    expect(mine.body.data).toEqual([
      expect.objectContaining({
        enrolmentId: res.body.assigned[0].enrolmentId,
        status: 'ASSIGNED',
        assignedBy: expect.objectContaining({ id: teacher.userId }),
        course: expect.objectContaining({ id: courseId, title: 'Fire Safety' }),
        version: expect.objectContaining({ id: versionId, versionNumber: 1 }),
      }),
    ]);

    const notes = await get(ctx, ann, '/me/notifications');
    expect(notes.body).toMatchObject({
      unreadCount: 1,
      data: [
        {
          id: res.body.assigned[0].notificationId,
          type: 'COURSE_ASSIGNED',
          title: 'Course assigned',
          body: 'You have been assigned Fire Safety',
          courseId,
          readAt: null,
        },
      ],
    });

    const audit = ctx.store.state.audit.filter((e) => e.action === 'enrolment.created');
    expect(audit).toEqual([
      expect.objectContaining({
        actorId: teacher.userId,
        targetType: 'enrolment',
        targetId: res.body.assigned[0].enrolmentId,
        metadata: expect.objectContaining({
          courseId,
          courseVersionId: versionId,
          versionNumber: 1,
          learnerId: ann.userId,
          notificationId: res.body.assigned[0].notificationId,
        }),
      }),
    ]);
  });

  it('bulk assignment; a retry skips learners already assigned (no second notification)', async () => {
    const { ctx, admin, teacher, learners } = await setup();
    const { courseId } = await ownedCourse(ctx, admin, teacher);
    const [ann, ben, cat] = learners;

    await assign(ctx, teacher, courseId, [ann]).expect(201);
    const bulk = await assign(ctx, teacher, courseId, [ann, ben, cat]);
    expect(bulk.status).toBe(201);
    expect(bulk.body.assigned.map((a: { learner: { id: string } }) => a.learner.id)).toEqual([
      ben.userId,
      cat.userId,
    ]);
    expect(bulk.body.alreadyAssigned).toEqual([
      { enrolmentId: expect.any(String), learner: expect.objectContaining({ id: ann.userId }) },
    ]);

    const retry = await assign(ctx, teacher, courseId, [ann, ben, cat]);
    expect(retry.status).toBe(200);
    expect(retry.body.assigned).toEqual([]);
    expect(retry.body.alreadyAssigned).toHaveLength(3);

    expect(ctx.enrolmentStore.state.enrolments).toHaveLength(3);
    expect(ctx.enrolmentStore.state.notifications).toHaveLength(3);
    for (const l of learners) {
      expect((await get(ctx, l, '/me/notifications')).body.unreadCount).toBe(1);
    }
    expect(ctx.store.state.audit.filter((e) => e.action === 'enrolment.created')).toHaveLength(3);
  });

  it('a concurrent duplicate (committed between check and insert) is reported, not doubled', async () => {
    const { ctx, admin, teacher, learners } = await setup();
    const { courseId, versionId } = await ownedCourse(ctx, admin, teacher);
    const [ann, ben] = learners;
    // Another request assigns Ann after this one checked for existing enrolments.
    ctx.enrolmentStore.beforeInsert = () => {
      ctx.enrolmentStore.state.enrolments.push({
        id: '00000000-0000-7000-8000-000000000001',
        learnerId: ann.userId,
        courseId,
        courseVersionId: versionId,
        assignedById: teacher.userId,
        assignedAt: new Date(),
        status: 'ASSIGNED',
        endedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    };
    const res = await assign(ctx, teacher, courseId, [ann, ben]);
    expect(res.status).toBe(201);
    expect(res.body.assigned.map((a: { learner: { id: string } }) => a.learner.id)).toEqual([
      ben.userId,
    ]);
    expect(res.body.alreadyAssigned).toEqual([
      {
        enrolmentId: '00000000-0000-7000-8000-000000000001',
        learner: expect.objectContaining({ id: ann.userId }),
      },
    ]);
    expect(ctx.enrolmentStore.state.notifications.map((n) => n.userId)).toEqual([ben.userId]);
  });

  it('keeps the exact version a learner was assigned when a newer version is published', async () => {
    const { ctx, admin, teacher, learners } = await setup();
    const { courseId, versionId: v1 } = await ownedCourse(ctx, admin, teacher);
    const [ann, ben] = learners;
    await assign(ctx, teacher, courseId, [ann]).expect(201);

    // Version 2 is published and version 1 archived (what SCRUM-58 publishing will do).
    const v2 = await ctx.store.transaction((tx) =>
      tx.insertVersion({
        courseId,
        versionNumber: 2,
        title: 'Fire Safety 2027',
        description: null,
        createdById: teacher.userId,
      }),
    );
    ctx.store.publishVersion(v2.id);
    ctx.store.state.versions.find((v) => v.id === v1)!.status = 'ARCHIVED';

    const res = await assign(ctx, teacher, courseId, [ann, ben]);
    expect(res.body.courseVersion).toEqual({ id: v2.id, versionNumber: 2 });
    expect(res.body.alreadyAssigned.map((a: { learner: { id: string } }) => a.learner.id)).toEqual([
      ann.userId,
    ]);
    const annCourses = (await get(ctx, ann, '/me/courses')).body.data;
    expect(annCourses.map((c: { version: { id: string } }) => c.version.id)).toEqual([v1]);
    const benCourses = (await get(ctx, ben, '/me/courses')).body.data;
    expect(benCourses[0]).toMatchObject({
      version: { id: v2.id, versionNumber: 2 },
      course: { title: 'Fire Safety 2027' },
    });
    expect(
      ctx.enrolmentStore.state.enrolments.find((e) => e.learnerId === ann.userId)!.courseVersionId,
    ).toBe(v1);
  });

  it('an Independent Course Creator assigns learners to their own published course', async () => {
    const { ctx, admin, creator, learners } = await setup();
    const { courseId } = await ownedCourse(ctx, admin, creator, { title: 'Own course' });
    expect((await assign(ctx, creator, courseId, [learners[0]])).status).toBe(201);
  });
});

describe('refused assignments write nothing (no enrolment, no notification)', () => {
  const nothingWritten = (ctx: Ctx) => {
    expect(ctx.enrolmentStore.state.enrolments).toEqual([]);
    expect(ctx.enrolmentStore.state.notifications).toEqual([]);
    expect(ctx.store.state.audit.filter((e) => e.action === 'enrolment.created')).toEqual([]);
  };

  it('a draft (unpublished) course cannot be assigned (403)', async () => {
    const { ctx, admin, teacher, learners } = await setup();
    const { courseId } = await ownedCourse(ctx, admin, teacher, { publish: false });
    const res = await assign(ctx, teacher, courseId, [learners[0]]);
    expect(res.status).toBe(403);
    expect(res.body.detail).toMatch(/published course/);
    nothingWritten(ctx);
  });

  it('a published course without a published version is a conflict (409)', async () => {
    const { ctx, admin, teacher, learners } = await setup();
    const { courseId } = await ownedCourse(ctx, admin, teacher, { publish: false });
    ctx.store.state.courses.find((c) => c.id === courseId)!.status = 'PUBLISHED';
    const res = await assign(ctx, teacher, courseId, [learners[0]]);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('NO_PUBLISHED_VERSION');
    nothingWritten(ctx);
  });

  it('one invalid learner refuses the whole request (422): staff, unknown or inactive', async () => {
    const { ctx, admin, teacher, teacher2, creator, learners } = await setup();
    const { courseId } = await ownedCourse(ctx, admin, teacher);
    ctx.users.users.get(learners[2].userId)!.isActive = false;
    for (const bad of [
      teacher2.userId,
      creator.userId,
      admin.userId,
      '00000000-0000-7000-8000-00000000dead',
      learners[2].userId,
    ]) {
      const res = await post(ctx, teacher, `/courses/${courseId}/assignments`, {
        learnerIds: [learners[0].userId, bad],
      });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('INVALID_LEARNERS');
      expect(res.body.detail).toContain(bad);
    }
    nothingWritten(ctx);
  });

  it('Admins, Learners and other Teachers get 404; delegates and owners without entitlement 403', async () => {
    const { ctx, admin, teacher, teacher2, creator, learners } = await setup();
    const { courseId } = await ownedCourse(ctx, admin, teacher);
    await post(ctx, teacher, `/courses/${courseId}/creator-permissions`, {
      creatorId: creator.userId,
      scopeType: 'ENTIRE_COURSE',
      canView: true,
      canEditVideos: true,
      canEditQuizzes: true,
      canSubmit: true,
    }).expect(201);

    for (const who of [admin, learners[0], teacher2]) {
      const res = await assign(ctx, who, courseId, [learners[1]]);
      expect(res.status).toBe(404);
      expect((await get(ctx, who, `/courses/${courseId}/assignments`)).status).toBe(404);
    }
    const delegated = await assign(ctx, creator, courseId, [learners[1]]);
    expect(delegated.status).toBe(403);
    expect((await get(ctx, creator, `/courses/${courseId}/assignments`)).status).toBe(403);

    const ents = (await get(ctx, admin, `/users/${teacher.userId}/entitlements`)).body.data;
    await post(ctx, admin, `/entitlements/${ents[0].id}/revoke`, { reason: 'plan ended' }).expect(
      200,
    );
    const noEnt = await assign(ctx, teacher, courseId, [learners[1]]);
    expect(noEnt.status).toBe(403);
    expect(noEnt.body.code).toBe('ENTITLEMENT_REQUIRED');

    nothingWritten(ctx);
    const denied = ctx.store.state.audit.filter(
      (e) => e.action === 'authz.denied' && e.metadata?.attempted === 'learner.assign',
    );
    expect(denied).toHaveLength(5);
  });

  it('a failed commit rolls back enrolments, notifications and audit together', async () => {
    const { ctx, admin, teacher, learners } = await setup();
    const { courseId } = await ownedCourse(ctx, admin, teacher);
    ctx.store.failNextCommit = true;
    const res = await assign(ctx, teacher, courseId, learners);
    expect(res.status).toBe(500);
    nothingWritten(ctx);
  });

  it.each([
    ['an empty list', { learnerIds: [] }],
    ['a repeated learner', 'dup'],
    ['more than 100 learners', 'many'],
    ['a malformed id', { learnerIds: ['not-a-uuid'] }],
    ['a caller-chosen version', 'version'],
    ['a caller-chosen assigner', 'assigner'],
    ['a caller-chosen status', 'status'],
    ['no body', {}],
  ])('rejects %s (400)', async (_label, body) => {
    const { ctx, admin, teacher, learners } = await setup();
    const { courseId, versionId } = await ownedCourse(ctx, admin, teacher);
    const id = learners[0].userId;
    const payload =
      body === 'dup'
        ? { learnerIds: [id, id] }
        : body === 'many'
          ? {
              learnerIds: Array.from(
                { length: 101 },
                (_, i) => `00000000-0000-7000-8000-${String(i).padStart(12, '0')}`,
              ),
            }
          : body === 'version'
            ? { learnerIds: [id], courseVersionId: versionId }
            : body === 'assigner'
              ? { learnerIds: [id], assignedById: id }
              : body === 'status'
                ? { learnerIds: [id], status: 'COMPLETED' }
                : body;
    const res = await post(ctx, teacher, `/courses/${courseId}/assignments`, payload as object);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    nothingWritten(ctx);
  });

  it('requires the CSRF token', async () => {
    const { ctx, admin, teacher, learners } = await setup();
    const { courseId } = await ownedCourse(ctx, admin, teacher);
    const res = await request(ctx.app)
      .post(`/api/v1/courses/${courseId}/assignments`)
      .set('Cookie', teacher.cookie)
      .send({ learnerIds: [learners[0].userId] });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('CSRF_INVALID');
  });
});

describe('learner isolation, My Courses and notifications', () => {
  it('a learner sees only their own courses and notifications', async () => {
    const { ctx, admin, teacher, learners } = await setup();
    const a = await ownedCourse(ctx, admin, teacher, { title: 'Course A' });
    const b = await post(ctx, teacher, '/courses', { title: 'Course B' }).expect(201);
    ctx.store.publishVersion(b.body.draftVersionId);
    const [ann, ben, cat] = learners;
    await assign(ctx, teacher, a.courseId, [ann, ben]).expect(201);
    await assign(ctx, teacher, b.body.id, [ben]).expect(201);

    const titles = async (who: LoggedIn) =>
      (await get(ctx, who, '/me/courses')).body.data.map(
        (c: { course: { title: string } }) => c.course.title,
      );
    expect(await titles(ann)).toEqual(['Course A']);
    expect(await titles(ben)).toEqual(['Course B', 'Course A']);
    expect(await titles(cat)).toEqual([]);

    const benNotes = (await get(ctx, ben, '/me/notifications')).body;
    expect(benNotes.data.map((n: { body: string }) => n.body)).toEqual([
      'You have been assigned Course B',
      'You have been assigned Course A',
    ]);
    expect((await get(ctx, cat, '/me/notifications')).body).toMatchObject({
      data: [],
      unreadCount: 0,
    });

    // Paging through My Courses.
    const first = await get(ctx, ben, '/me/courses?limit=1');
    expect(first.body.data).toHaveLength(1);
    const second = await get(ctx, ben, `/me/courses?limit=1&cursor=${first.body.page.nextCursor}`);
    expect(second.body.data[0].course.title).toBe('Course A');
    expect(second.body.page.nextCursor).toBeNull();
  });

  it('marks a notification read once (audited); another user cannot (404)', async () => {
    const { ctx, admin, teacher, learners } = await setup();
    const { courseId } = await ownedCourse(ctx, admin, teacher);
    const [ann, ben] = learners;
    const res = await assign(ctx, teacher, courseId, [ann]).expect(201);
    const noteId = res.body.assigned[0].notificationId as string;

    expect((await post(ctx, ben, `/me/notifications/${noteId}/read`)).status).toBe(404);
    expect((await post(ctx, teacher, `/me/notifications/${noteId}/read`)).status).toBe(404);

    const read = await post(ctx, ann, `/me/notifications/${noteId}/read`);
    expect(read.status).toBe(200);
    expect(read.body.readAt).toEqual(expect.any(String));
    const again = await post(ctx, ann, `/me/notifications/${noteId}/read`);
    expect(again.body.readAt).toBe(read.body.readAt);
    expect(ctx.store.state.audit.filter((e) => e.action === 'notification.read')).toHaveLength(1);

    expect((await get(ctx, ann, '/me/notifications')).body.unreadCount).toBe(0);
    expect((await get(ctx, ann, '/me/notifications?unreadOnly=true')).body.data).toEqual([]);
  });

  it('My Courses is for learners only; notifications are for every account', async () => {
    const { ctx, admin, teacher } = await setup();
    expect((await get(ctx, teacher, '/me/courses')).status).toBe(403);
    expect((await get(ctx, admin, '/me/courses')).status).toBe(403);
    expect((await get(ctx, teacher, '/me/notifications')).status).toBe(200);
    expect((await get(ctx, admin, '/me/notifications')).status).toBe(200);
  });

  it("the owner's assignment list shows learners and pinned versions", async () => {
    const { ctx, admin, teacher, learners } = await setup();
    const { courseId, versionId } = await ownedCourse(ctx, admin, teacher);
    await assign(ctx, teacher, courseId, learners).expect(201);
    const list = await get(ctx, teacher, `/courses/${courseId}/assignments?limit=2`);
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(2);
    expect(list.body.data[0]).toMatchObject({
      status: 'ASSIGNED',
      courseVersion: { id: versionId, versionNumber: 1 },
      assignedBy: { id: teacher.userId },
    });
    expect(list.body.page.nextCursor).toEqual(expect.any(String));
  });
});

describe('learner directory', () => {
  it('lists active learners only, for entitled course owners', async () => {
    const { ctx, admin, teacher, creator, learners } = await setup();
    expect((await get(ctx, teacher, '/learners')).status).toBe(403); // no entitlement yet
    await entitle(ctx, admin, teacher);
    ctx.users.users.get(learners[2].userId)!.isActive = false;
    const all = await get(ctx, teacher, '/learners');
    expect(all.body.data.map((u: { email: string }) => u.email).sort()).toEqual([
      'ann@uni.test',
      'ben@uni.test',
    ]);
    expect(Object.keys(all.body.data[0]).sort()).toEqual(['displayName', 'email', 'id']);
    const q = await get(ctx, teacher, '/learners?q=BEN');
    expect(q.body.data.map((u: { email: string }) => u.email)).toEqual(['ben@uni.test']);
    for (const who of [learners[0], admin, creator]) {
      expect((await get(ctx, who, '/learners')).status).toBe(403);
    }
  });
});
