/**
 * SCRUM-57 content submission and Teacher review through the HTTP layer (MOCKED IdP, fake
 * Redis, in-memory stores; real routing, guards, CSRF, validation, policies and RFC 9457
 * errors). The edit lock while SUBMITTED is enforced by PostgreSQL and tested in tests/db.
 */
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { reviewBlockersOf } from '../src/modules/contentReview/application/contentReviewService.js';
import { buildAuthApp, login, type LoggedIn } from './support/authHarness.js';

async function setup() {
  const ctx = buildAuthApp();
  const admin = await login(ctx, { subject: 'a', email: 'admin@uni.test', role: 'ADMIN' });
  const teacher = await login(ctx, { subject: 't', email: 'teacher@uni.test', role: 'TEACHER' });
  const teacher2 = await login(ctx, { subject: 't2', email: 't2@uni.test', role: 'TEACHER' });
  const creator = await login(ctx, { subject: 'c', email: 'cc@uni.test', role: 'COURSE_CREATOR' });
  const creator2 = await login(ctx, {
    subject: 'c2',
    email: 'c2@uni.test',
    role: 'COURSE_CREATOR',
  });
  const learner = await login(ctx, { subject: 'l', email: 'learner@uni.test' });
  return { ctx, admin, teacher, teacher2, creator, creator2, learner };
}
type Ctx = Awaited<ReturnType<typeof setup>>['ctx'];

const get = (ctx: Ctx, who: LoggedIn, path: string) =>
  request(ctx.app).get(`/api/v1${path}`).set('Cookie', who.cookie);
const send = (ctx: Ctx, who: LoggedIn, method: 'post' | 'patch', path: string, body: object = {}) =>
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

/** Owner's course with two modules and one video in each. */
async function course(ctx: Ctx, admin: LoggedIn, owner: LoggedIn) {
  await entitle(ctx, admin, owner);
  const c = await send(ctx, owner, 'post', '/courses', { title: 'Respect at Work' }).expect(201);
  const courseId = c.body.id as string;
  const versionId = c.body.draftVersionId as string;
  const mod = async (title: string) =>
    (
      await send(ctx, owner, 'post', `/courses/${courseId}/versions/${versionId}/modules`, {
        title,
      })
    ).body.id as string;
  const m1 = await mod('Basics');
  const m2 = await mod('Practice');
  const video = async (moduleId: string, title: string) =>
    (
      await send(
        ctx,
        owner,
        'post',
        `/courses/${courseId}/versions/${versionId}/modules/${moduleId}/videos`,
        { title, durationSeconds: 120 },
      ).expect(201)
    ).body.id as string;
  return {
    courseId,
    versionId,
    m1,
    m2,
    v1: await video(m1, 'Lesson 1.1'),
    v2: await video(m2, 'Lesson 2.1'),
  };
}

const delegate = (ctx: Ctx, teacher: LoggedIn, courseId: string, who: LoggedIn, over: object) =>
  send(ctx, teacher, 'post', `/courses/${courseId}/creator-permissions`, {
    creatorId: who.userId,
    canView: true,
    canEditVideos: true,
    canEditQuizzes: false,
    canSubmit: true,
    ...over,
  }).expect(201);

async function delegated() {
  const s = await setup();
  const c = await course(s.ctx, s.admin, s.teacher);
  await delegate(s.ctx, s.teacher, c.courseId, s.creator, {
    scopeType: 'SELECTED_MODULES',
    courseVersionId: c.versionId,
    moduleIds: [c.m1],
  });
  return { ...s, ...c };
}

describe('submit → review → approve, bound to the exact revision', () => {
  it('a delegate submits; the owning Teacher approves; history, queue and audit agree', async () => {
    const { ctx, teacher, creator, courseId, v1 } = await delegated();

    const status = await get(ctx, creator, `/videos/${v1}/reviews`);
    expect(status.body.review).toMatchObject({ state: 'DRAFT', revision: 1, lastDecision: null });

    const submitted = await send(ctx, creator, 'post', `/videos/${v1}/submit`, { revision: 1 });
    expect(submitted.status).toBe(200);
    expect(submitted.body).toMatchObject({
      videoId: v1,
      courseId,
      state: 'SUBMITTED',
      submittedRevision: 1,
      submittedBy: { id: creator.userId },
      lastDecision: { action: 'SUBMITTED', by: { id: creator.userId } },
    });

    const queue = await get(ctx, teacher, `/courses/${courseId}/reviews`);
    expect(queue.body.data.map((r: { videoId: string }) => r.videoId)).toEqual([v1]);
    expect(queue.body.data[0]).toMatchObject({ title: 'Lesson 1.1', state: 'SUBMITTED' });

    const approved = await send(ctx, teacher, 'post', `/videos/${v1}/review`, {
      revision: 1,
      decision: 'APPROVE',
    });
    expect(approved.body).toMatchObject({ state: 'APPROVED', approvedRevision: 1 });
    expect((await get(ctx, teacher, `/courses/${courseId}/reviews`)).body.data).toEqual([]);
    expect(
      (await get(ctx, teacher, `/courses/${courseId}/reviews?state=APPROVED`)).body.data,
    ).toHaveLength(1);

    const history = (await get(ctx, creator, `/videos/${v1}/reviews`)).body.history;
    expect(history.map((h: { action: string }) => h.action)).toEqual(['SUBMITTED', 'APPROVED']);
    expect(
      ctx.store.state.audit
        .filter((e) => e.targetId === v1 && e.action.startsWith('content.'))
        .map((e) => [e.action, e.actorId]),
    ).toEqual([
      ['content.submitted', creator.userId],
      ['content.approved', teacher.userId],
    ]);
  });

  it('request changes needs a comment; the creator sees it; editing returns to DRAFT; resubmit', async () => {
    const { ctx, teacher, creator, v1 } = await delegated();
    await send(ctx, creator, 'post', `/videos/${v1}/submit`, { revision: 1 }).expect(200);

    const noComment = await send(ctx, teacher, 'post', `/videos/${v1}/review`, {
      revision: 1,
      decision: 'REQUEST_CHANGES',
      comment: '   ',
    });
    expect(noComment.status).toBe(422);
    expect(noComment.body.code).toBe('COMMENT_REQUIRED');

    const changes = await send(ctx, teacher, 'post', `/videos/${v1}/review`, {
      revision: 1,
      decision: 'REQUEST_CHANGES',
      comment: '  Trim the introduction. ',
    });
    expect(changes.body).toMatchObject({
      state: 'CHANGES_REQUESTED',
      lastDecision: { action: 'CHANGES_REQUESTED', comment: 'Trim the introduction.' },
    });

    const mine = await get(ctx, creator, '/me/submissions');
    expect(mine.body.data).toEqual([
      expect.objectContaining({
        videoId: v1,
        state: 'CHANGES_REQUESTED',
        lastDecision: expect.objectContaining({ comment: 'Trim the introduction.' }),
      }),
    ]);

    // Resubmitting unchanged content is refused; editing makes it DRAFT revision 2.
    const unchanged = await send(ctx, creator, 'post', `/videos/${v1}/submit`, { revision: 1 });
    expect(unchanged.status).toBe(409);
    expect(unchanged.body.code).toBe('NOT_SUBMITTABLE');
    await send(ctx, creator, 'patch', `/videos/${v1}`, { title: 'Lesson 1.1 (short)' }).expect(200);
    const again = await send(ctx, creator, 'post', `/videos/${v1}/submit`, { revision: 2 });
    expect(again.body).toMatchObject({ state: 'SUBMITTED', revision: 2, submittedRevision: 2 });
  });

  it('editing approved content returns it to DRAFT (the approval is cleared)', async () => {
    const { ctx, teacher, creator, v1 } = await delegated();
    await send(ctx, creator, 'post', `/videos/${v1}/submit`, { revision: 1 }).expect(200);
    await send(ctx, teacher, 'post', `/videos/${v1}/review`, {
      revision: 1,
      decision: 'APPROVE',
    }).expect(200);
    await send(ctx, creator, 'patch', `/videos/${v1}`, { durationSeconds: 150 }).expect(200);
    expect((await get(ctx, teacher, `/videos/${v1}/reviews`)).body.review).toMatchObject({
      state: 'DRAFT',
      revision: 2,
      approvedRevision: null,
    });
  });

  it('a stale submit or review (content changed meanwhile) is refused (409)', async () => {
    const { ctx, teacher, creator, v1 } = await delegated();
    await send(ctx, creator, 'patch', `/videos/${v1}`, { title: 'Changed' }).expect(200);
    const staleSubmit = await send(ctx, creator, 'post', `/videos/${v1}/submit`, { revision: 1 });
    expect(staleSubmit.status).toBe(409);
    expect(staleSubmit.body.code).toBe('STALE_REVISION');
    await send(ctx, creator, 'post', `/videos/${v1}/submit`, { revision: 2 }).expect(200);
    const staleReview = await send(ctx, teacher, 'post', `/videos/${v1}/review`, {
      revision: 1,
      decision: 'APPROVE',
    });
    expect(staleReview.status).toBe(409);
    expect(staleReview.body.code).toBe('STALE_REVISION');
  });

  it('owners skip review: the Teacher and an Independent Creator approve on submit', async () => {
    const { ctx, admin, teacher, creator2 } = await setup();
    const t = await course(ctx, admin, teacher);
    const own = await send(ctx, teacher, 'post', `/videos/${t.v2}/submit`, { revision: 1 });
    expect(own.body).toMatchObject({
      state: 'APPROVED',
      approvedRevision: 1,
      lastDecision: { action: 'APPROVED_WITHOUT_REVIEW' },
    });
    const i = await course(ctx, admin, creator2);
    const indie = await send(ctx, creator2, 'post', `/videos/${i.v1}/submit`, { revision: 1 });
    expect(indie.body.state).toBe('APPROVED');
    // An Independent Creator has nothing to review (403).
    expect(
      (
        await send(ctx, creator2, 'post', `/videos/${i.v1}/review`, {
          revision: 1,
          decision: 'APPROVE',
        })
      ).status,
    ).toBe(403);
  });
});

describe('who may submit and review', () => {
  it('a delegate submits only inside the delegated modules (404 outside) and with "can submit"', async () => {
    const { ctx, teacher, creator, creator2, courseId, versionId, m1, v1, v2 } = await delegated();
    expect((await send(ctx, creator, 'post', `/videos/${v2}/submit`, { revision: 1 })).status).toBe(
      404,
    );
    expect((await get(ctx, creator, `/videos/${v2}/reviews`)).status).toBe(404);

    await delegate(ctx, teacher, courseId, creator2, {
      scopeType: 'SELECTED_MODULES',
      courseVersionId: versionId,
      moduleIds: [m1],
      canSubmit: false,
    });
    const noFlag = await send(ctx, creator2, 'post', `/videos/${v1}/submit`, { revision: 1 });
    expect(noFlag.status).toBe(403);
  });

  it('only the owning Teacher reviews; Admins, Learners and other Teachers get 404', async () => {
    const { ctx, admin, teacher2, learner, creator, courseId, v1 } = await delegated();
    await send(ctx, creator, 'post', `/videos/${v1}/submit`, { revision: 1 }).expect(200);
    const body = { revision: 1, decision: 'APPROVE' };
    expect((await send(ctx, creator, 'post', `/videos/${v1}/review`, body)).status).toBe(403);
    expect((await get(ctx, creator, `/courses/${courseId}/reviews`)).status).toBe(403);
    for (const who of [admin, teacher2, learner]) {
      expect((await send(ctx, who, 'post', `/videos/${v1}/review`, body)).status).toBe(404);
      expect((await send(ctx, who, 'post', `/videos/${v1}/submit`, { revision: 1 })).status).toBe(
        404,
      );
      expect((await get(ctx, who, `/courses/${courseId}/reviews`)).status).toBe(404);
      expect((await get(ctx, who, `/videos/${v1}/reviews`)).status).toBe(404);
    }
    const denied = ctx.store.state.audit.filter(
      (e) => e.action === 'authz.denied' && e.targetType === 'video',
    );
    expect(denied.length).toBeGreaterThanOrEqual(7);
    expect(ctx.reviewStore.reviews.get(v1)!.review.state).toBe('SUBMITTED');
  });

  it('a revoked grant ends submit access on the next request', async () => {
    const { ctx, teacher, creator, courseId, v1 } = await delegated();
    const grants = (await get(ctx, teacher, `/courses/${courseId}/creator-permissions`)).body.data;
    await send(ctx, teacher, 'post', `/creator-permissions/${grants[0].id}/revoke`, {
      reason: 'work finished',
    }).expect(200);
    expect((await send(ctx, creator, 'post', `/videos/${v1}/submit`, { revision: 1 })).status).toBe(
      404,
    );
    expect((await get(ctx, creator, '/me/submissions')).body.data).toEqual([]);
  });

  it('My Submissions is for Course Creators only and lists only their own', async () => {
    const { ctx, teacher, learner, creator, v1 } = await delegated();
    await send(ctx, creator, 'post', `/videos/${v1}/submit`, { revision: 1 }).expect(200);
    expect((await get(ctx, teacher, '/me/submissions')).status).toBe(403);
    expect((await get(ctx, learner, '/me/submissions')).status).toBe(403);
    const mine = await get(ctx, creator, '/me/submissions?state=SUBMITTED');
    expect(mine.body.data.map((r: { videoId: string }) => r.videoId)).toEqual([v1]);
  });

  it('never takes status, reviewer or submitter from the body; validates the decision', async () => {
    const { ctx, teacher, creator, v1 } = await delegated();
    for (const body of [
      { revision: 1, state: 'APPROVED' },
      { revision: 1, submittedById: teacher.userId },
      {},
      { revision: 0 },
    ]) {
      expect((await send(ctx, creator, 'post', `/videos/${v1}/submit`, body)).status).toBe(400);
    }
    await send(ctx, creator, 'post', `/videos/${v1}/submit`, { revision: 1 }).expect(200);
    for (const body of [
      { revision: 1, decision: 'MAYBE' },
      { revision: 1, decision: 'APPROVE', reviewerId: teacher.userId },
      { revision: 1, decision: 'APPROVE', comment: 'x'.repeat(2001) },
    ]) {
      expect((await send(ctx, teacher, 'post', `/videos/${v1}/review`, body)).status).toBe(400);
    }
    const noCsrf = await request(ctx.app)
      .post(`/api/v1/videos/${v1}/review`)
      .set('Cookie', teacher.cookie)
      .send({ revision: 1, decision: 'APPROVE' });
    expect(noCsrf.status).toBe(403);
  });

  it('published versions are immutable: no review changes (409)', async () => {
    const { ctx, teacher, versionId, v1 } = await delegated();
    ctx.store.publishVersion(versionId);
    const res = await send(ctx, teacher, 'post', `/videos/${v1}/submit`, { revision: 1 });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('VERSION_NOT_EDITABLE');
  });

  it('a failed commit leaves neither the new state, the history row nor the audit event', async () => {
    const { ctx, creator, v1 } = await delegated();
    const audit = ctx.store.state.audit.length;
    ctx.store.failNextCommit = true;
    expect((await send(ctx, creator, 'post', `/videos/${v1}/submit`, { revision: 1 })).status).toBe(
      500,
    );
    expect(ctx.reviewStore.reviews.get(v1)!.review.state).toBe('DRAFT');
    expect(ctx.reviewStore.events).toEqual([]);
    expect(ctx.store.state.audit).toHaveLength(audit);
  });
});

describe('publish check for SCRUM-58', () => {
  it('lists every video of a Teacher course not approved at its current revision', async () => {
    const { ctx, teacher, creator, versionId, v1, v2 } = await delegated();
    await send(ctx, creator, 'post', `/videos/${v1}/submit`, { revision: 1 }).expect(200);
    await send(ctx, teacher, 'post', `/videos/${v1}/review`, {
      revision: 1,
      decision: 'APPROVE',
    }).expect(200);
    const videos = ctx.store.state.videos.filter((v) => v.courseVersionId === versionId);
    const reviews = await ctx.reviewStore.read.listVersionReviews([versionId]);
    expect(reviewBlockersOf(videos, reviews, 'TEACHER')).toEqual([
      {
        path: `video:${v2}`,
        code: 'CONTENT_NOT_APPROVED',
        message: '"Lesson 2.1" is DRAFT; the Teacher must approve it.',
      },
    ]);
    expect(reviewBlockersOf(videos, reviews, 'COURSE_CREATOR')).toEqual([]);
  });
});
