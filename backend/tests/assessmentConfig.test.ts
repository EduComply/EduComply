/**
 * SCRUM-19 — final-assessment settings: pure rules, the use case (in-memory store) and the HTTP
 * layer (MOCKED IdP and stores; real routing, guards, CSRF, validation and policies).
 */
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { AccessService } from '../src/modules/access/application/accessService.js';
import type { Clock } from '../src/modules/access/application/ports.js';
import type { AuthUser } from '../src/modules/auth/application/ports.js';
import { CourseService } from '../src/modules/courses/application/courseService.js';
import {
  validateAssessmentSettings,
  type AssessmentSettings,
} from '../src/modules/courses/domain/assessmentConfig.js';
import type { StoredRoleName } from '../src/modules/users/domain/roles.js';
import { buildAuthApp, login, type LoggedIn } from './support/authHarness.js';
import { MemoryAccess } from './support/memoryAccess.js';

const valid: AssessmentSettings = {
  passMarkPercent: 70,
  maxAttempts: 3,
  questionCount: 10,
  selectionMode: 'RANDOM',
  questionBankId: null,
  rules: [],
};

const fields = (s: AssessmentSettings) => validateAssessmentSettings(s).map((p) => p.field);

describe('validateAssessmentSettings', () => {
  it('accepts the limits: pass mark 0 and 100, one attempt', () => {
    expect(fields(valid)).toEqual([]);
    expect(fields({ ...valid, passMarkPercent: 0, maxAttempts: 1 })).toEqual([]);
    expect(fields({ ...valid, passMarkPercent: 100 })).toEqual([]);
  });

  it('rejects a pass mark outside 0–100, zero attempts and zero questions', () => {
    expect(fields({ ...valid, passMarkPercent: 101 })).toEqual(['passMarkPercent']);
    expect(fields({ ...valid, passMarkPercent: -1 })).toEqual(['passMarkPercent']);
    expect(fields({ ...valid, passMarkPercent: 50.5 })).toEqual(['passMarkPercent']);
    expect(fields({ ...valid, maxAttempts: 0 })).toEqual(['maxAttempts']);
    expect(fields({ ...valid, questionCount: 0 })).toEqual(['questionCount']);
  });

  it('rule counts must add up to the question count', () => {
    const rules = [
      { topic: 'Consent', difficulty: null, questionCount: 6 },
      { topic: null, difficulty: 'HARD' as const, questionCount: 4 },
    ];
    expect(fields({ ...valid, rules })).toEqual([]);
    expect(fields({ ...valid, questionCount: 12, rules })).toEqual(['rules']);
  });

  it('a rule needs a topic or a difficulty, and rules cannot repeat', () => {
    expect(
      fields({ ...valid, rules: [{ topic: null, difficulty: null, questionCount: 10 }] }),
    ).toEqual(['rules[0]']);
    expect(
      fields({
        ...valid,
        rules: [
          { topic: 'Consent', difficulty: 'EASY', questionCount: 5 },
          { topic: 'consent', difficulty: 'EASY', questionCount: 5 },
        ],
      }),
    ).toEqual(['rules[1]']);
  });
});

// ── Use case ───────────────────────────────────────────────────────────────────────────────

const now = new Date('2026-12-11T09:00:00.000Z');
const clock: Clock = { now: () => now };
const ctx = { requestId: 'req-scrum-19' };

let users: Map<string, AuthUser>;
let store: MemoryAccess;
let access: AccessService;
let courses: CourseService;

function user(role: StoredRoleName, name: string): AuthUser {
  const u: AuthUser = {
    id: randomUUID(),
    email: `${name}@uni.test`,
    fullName: name,
    role,
    userType: 'STAFF',
    department: null,
    institutionalId: null,
    isActive: true,
    lastLoginAt: null,
    createdAt: now,
    updatedAt: now,
  };
  users.set(u.id, u);
  return u;
}

const code = (p: Promise<unknown>) =>
  p.then(
    () => 'OK',
    (e: { status?: number; code?: string }) => `${e.status} ${e.code}`,
  );

const entitle = (admin: AuthUser, holder: AuthUser) =>
  access.grantEntitlement(
    admin,
    holder.id,
    { canCreateCourse: true, canPublishCourse: true, activate: true, reason: 'annual plan' },
    ctx,
  );

describe('CourseService assessment settings', () => {
  let admin: AuthUser;
  let teacher: AuthUser;
  let teacher2: AuthUser;
  let creator: AuthUser;

  beforeEach(() => {
    users = new Map();
    store = new MemoryAccess(users);
    access = new AccessService(store, clock);
    courses = new CourseService(store, clock, (db, list) => access.permissionViews(db, list));
    admin = user('ADMIN', 'admin');
    teacher = user('TEACHER', 'teacher');
    teacher2 = user('TEACHER', 'teacher2');
    creator = user('COURSE_CREATOR', 'creator');
  });

  async function draftCourse() {
    await entitle(admin, teacher);
    const course = await courses.create(teacher, { title: 'Respect at Work' }, ctx);
    return { courseId: course.id, versionId: course.draftVersionId! };
  }

  it('the owner saves, reads and replaces settings; every save is audited with before/after', async () => {
    const { courseId, versionId } = await draftCourse();
    expect(await courses.getAssessmentConfig(teacher, courseId, versionId)).toEqual({
      assessmentConfig: null,
      editable: true,
    });

    const first = await courses.saveAssessmentConfig(teacher, courseId, versionId, valid, ctx);
    expect(first).toMatchObject({ ...valid, courseVersionId: versionId, updatedById: teacher.id });

    const rules = [
      { topic: '  Consent ', difficulty: null, questionCount: 7 },
      { topic: null, difficulty: 'HARD' as const, questionCount: 3 },
    ];
    const second = await courses.saveAssessmentConfig(
      teacher,
      courseId,
      versionId,
      { ...valid, passMarkPercent: 80, selectionMode: 'FIXED', rules },
      ctx,
    );
    expect(second.id).toBe(first.id);
    expect(second.rules).toEqual([
      { topic: 'Consent', difficulty: null, questionCount: 7 },
      { topic: null, difficulty: 'HARD', questionCount: 3 },
    ]);

    const events = store.state.audit.filter((e) => e.action === 'assessment_config.updated');
    expect(events).toHaveLength(2);
    expect(events[0]!.metadata).toMatchObject({ before: null, after: { passMarkPercent: 70 } });
    expect(events[1]!.metadata).toMatchObject({
      before: { passMarkPercent: 70 },
      after: { passMarkPercent: 80, selectionMode: 'FIXED' },
    });
    expect(events[1]).toMatchObject({ targetType: 'course_version', targetId: versionId });
  });

  it('settings of a published version are refused (409) and stay unchanged', async () => {
    const { courseId, versionId } = await draftCourse();
    await courses.saveAssessmentConfig(teacher, courseId, versionId, valid, ctx);
    store.publishVersion(versionId);
    expect(
      await code(
        courses.saveAssessmentConfig(
          teacher,
          courseId,
          versionId,
          { ...valid, passMarkPercent: 10 },
          ctx,
        ),
      ),
    ).toBe('409 VERSION_NOT_EDITABLE');
    const view = await courses.getAssessmentConfig(teacher, courseId, versionId);
    expect(view.assessmentConfig?.passMarkPercent).toBe(70);
    expect(view.editable).toBe(false);
  });

  it('invalid combinations are refused (422) and nothing is written', async () => {
    const { courseId, versionId } = await draftCourse();
    const bad = {
      ...valid,
      rules: [{ topic: 'Consent', difficulty: null, questionCount: 4 }],
    };
    expect(await code(courses.saveAssessmentConfig(teacher, courseId, versionId, bad, ctx))).toBe(
      '422 INVALID_ASSESSMENT_CONFIG',
    );
    expect(store.state.assessments).toHaveLength(0);
    expect(store.state.audit.some((e) => e.action === 'assessment_config.updated')).toBe(false);
  });

  it('only the entitled owner may change settings: delegates 403, others 404, no entitlement 403', async () => {
    const { courseId, versionId } = await draftCourse();
    await access.grantPermission(
      teacher,
      courseId,
      creator.id,
      {
        canView: true,
        canEditVideos: true,
        canEditQuizzes: true,
        canSubmit: true,
        scopeType: 'ENTIRE_COURSE',
        moduleIds: [],
      },
      ctx,
    );
    const save = (who: AuthUser) =>
      code(courses.saveAssessmentConfig(who, courseId, versionId, valid, ctx));

    expect(await save(creator)).toBe('403 FORBIDDEN');
    expect(await save(teacher2)).toBe('404 NOT_FOUND');
    expect(await save(admin)).toBe('404 NOT_FOUND');
    expect(store.state.audit.filter((e) => e.action === 'authz.denied')).toHaveLength(3);

    // A delegate may read the settings but not edit them.
    expect((await courses.getAssessmentConfig(creator, courseId, versionId)).editable).toBe(false);

    const ent = store.state.entitlements.find((e) => e.userId === teacher.id)!;
    await access.revokeEntitlement(admin, ent.id, 'plan ended', ctx);
    expect(await save(teacher)).toBe('403 ENTITLEMENT_REQUIRED');
  });

  it('an unknown version of an owned course is 404', async () => {
    const { courseId } = await draftCourse();
    expect(
      await code(courses.saveAssessmentConfig(teacher, courseId, randomUUID(), valid, ctx)),
    ).toBe('404 NOT_FOUND');
  });
});

// ── HTTP ───────────────────────────────────────────────────────────────────────────────────

describe('PUT/GET /courses/{id}/versions/{id}/assessment-config', () => {
  async function setup() {
    const ctx = buildAuthApp();
    const admin = await login(ctx, { subject: 'a', email: 'admin@uni.test', role: 'ADMIN' });
    const teacher = await login(ctx, { subject: 't', email: 'teacher@uni.test', role: 'TEACHER' });
    const learner = await login(ctx, { subject: 'l', email: 'learner@uni.test' });
    await request(ctx.app)
      .post(`/api/v1/users/${teacher.userId}/entitlements`)
      .set('Cookie', admin.cookie)
      .set('X-CSRF-Token', admin.csrf)
      .send({ canCreateCourse: true, canPublishCourse: true, activate: true, reason: 'plan ok' })
      .expect(201);
    const course = await request(ctx.app)
      .post('/api/v1/courses')
      .set('Cookie', teacher.cookie)
      .set('X-CSRF-Token', teacher.csrf)
      .send({ title: 'Assessment course' })
      .expect(201);
    const path = `/api/v1/courses/${course.body.id}/versions/${course.body.draftVersionId}/assessment-config`;
    return { app: ctx.app, teacher, learner, path };
  }

  const put = (app: Parameters<typeof request>[0], who: LoggedIn, path: string, body: object) =>
    request(app).put(path).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).send(body);

  it('saves and returns the settings', async () => {
    const { app, teacher, path } = await setup();
    const saved = await put(app, teacher, path, {
      passMarkPercent: 75,
      maxAttempts: 2,
      questionCount: 5,
      selectionMode: 'RANDOM',
      rules: [{ difficulty: 'EASY', questionCount: 5 }],
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      passMarkPercent: 75,
      questionBankId: null,
      rules: [{ topic: null, difficulty: 'EASY', questionCount: 5 }],
    });
    const read = await request(app).get(path).set('Cookie', teacher.cookie);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ editable: true, assessmentConfig: { passMarkPercent: 75 } });
  });

  it('400 for out-of-range values and unknown fields, 422 for rule totals, 403 without CSRF', async () => {
    const { app, teacher, learner, path } = await setup();
    const base = { passMarkPercent: 70, maxAttempts: 1, questionCount: 5, selectionMode: 'FIXED' };
    expect((await put(app, teacher, path, { ...base, passMarkPercent: 120 })).status).toBe(400);
    expect((await put(app, teacher, path, { ...base, maxAttempts: 0 })).status).toBe(400);
    expect((await put(app, teacher, path, { ...base, updatedById: teacher.userId })).status).toBe(
      400,
    );
    const mismatch = await put(app, teacher, path, {
      ...base,
      rules: [{ topic: 'Consent', questionCount: 3 }],
    });
    expect(mismatch.status).toBe(422);
    expect(mismatch.body.code).toBe('INVALID_ASSESSMENT_CONFIG');
    const noCsrf = await request(app).put(path).set('Cookie', teacher.cookie).send(base);
    expect(noCsrf.status).toBe(403);
    expect((await put(app, learner, path, base)).status).toBe(404);
  });
});
