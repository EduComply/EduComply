/**
 * SCRUM-60 checkpoint questions at video timestamps: use cases with the in-memory stores
 * (MOCKS of PostgreSQL with the same invariants), using real SCRUM-18 question banks. HTTP
 * mapping: tests/checkpointsHttp.test.ts; database rules: tests/db/checkpoints.test.ts.
 */
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { AccessService } from '../src/modules/access/application/accessService.js';
import type { Clock } from '../src/modules/access/application/ports.js';
import type { AuthUser } from '../src/modules/auth/application/ports.js';
import { CheckpointService } from '../src/modules/checkpoints/application/checkpointService.js';
import { CourseService } from '../src/modules/courses/application/courseService.js';
import { VideoService } from '../src/modules/courses/application/videoService.js';
import { QuestionBankService } from '../src/modules/questionBanks/application/questionBankService.js';
import type { StoredRoleName } from '../src/modules/users/domain/roles.js';
import { MemoryAccess } from './support/memoryAccess.js';
import { MemoryCheckpoint } from './support/memoryCheckpoint.js';
import { MemoryQuestionBank } from './support/memoryQuestionBank.js';

const clock: Clock = { now: () => new Date('2026-12-12T10:00:00.000Z') };
const ctx = { requestId: 'req-checkpoints' };
const flags = { canView: true, canEditVideos: true, canEditQuizzes: true, canSubmit: true };

let users: Map<string, AuthUser>;
let store: MemoryAccess;
let checkpointStore: MemoryCheckpoint;
let access: AccessService;
let courses: CourseService;
let videos: VideoService;
let banks: QuestionBankService;
let checkpoints: CheckpointService;
let admin: AuthUser;
let teacher: AuthUser;
let teacher2: AuthUser;
let creator: AuthUser;
let learner: AuthUser;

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
    createdAt: clock.now(),
    updatedAt: clock.now(),
  };
  users.set(u.id, u);
  return u;
}

const code = (p: Promise<unknown>) =>
  p.then(
    () => 'OK',
    (e: { status?: number; code?: string }) => `${e.status} ${e.code}`,
  );

beforeEach(async () => {
  users = new Map();
  store = new MemoryAccess(users);
  const bankStore = new MemoryQuestionBank(store);
  checkpointStore = new MemoryCheckpoint(store, bankStore);
  access = new AccessService(store, clock);
  courses = new CourseService(store, clock, (db, list) => access.permissionViews(db, list));
  videos = new VideoService(store, clock);
  banks = new QuestionBankService(bankStore, clock);
  checkpoints = new CheckpointService(checkpointStore, clock);
  admin = user('ADMIN', 'admin');
  teacher = user('TEACHER', 'teacher');
  teacher2 = user('TEACHER', 'teacher2');
  creator = user('COURSE_CREATOR', 'creator');
  learner = user('LEARNER', 'learner');
  for (const holder of [teacher, teacher2]) {
    await access.grantEntitlement(
      admin,
      holder.id,
      { canCreateCourse: true, canPublishCourse: true, activate: true, reason: 'plan' },
      ctx,
    );
  }
});

const tf = (prompt: string) => ({
  type: 'TRUE_FALSE' as const,
  prompt,
  topic: null,
  difficulty: 'EASY' as const,
  explanation: null,
  correctAnswer: true,
});

/** A draft course with a 300 s lesson in M1, a lesson in M2, and a bank of two questions. */
async function setup(owner: AuthUser = teacher) {
  const course = await courses.create(owner, { title: 'Respect at Work' }, ctx);
  const versionId = course.draftVersionId!;
  const m1 = await courses.createModule(owner, course.id, versionId, { title: 'M1' }, ctx);
  const m2 = await courses.createModule(owner, course.id, versionId, { title: 'M2' }, ctx);
  const lesson = await videos.create(
    owner,
    course.id,
    versionId,
    m1.id,
    { title: 'Intro', durationSeconds: 300 },
    ctx,
  );
  const other = await videos.create(
    owner,
    course.id,
    versionId,
    m2.id,
    { title: 'Other', durationSeconds: 300 },
    ctx,
  );
  const bank = await banks.createBank(owner, course.id, { name: 'Main bank' }, ctx);
  const q1 = await banks.createQuestion(owner, course.id, bank.id, tf('Q1'), ctx);
  const q2 = await banks.createQuestion(owner, course.id, bank.id, tf('Q2'), ctx);
  return { courseId: course.id, versionId, m1, lesson, other, bankId: bank.id, q1, q2 };
}

const at = (timestampSeconds: number, replayFromSeconds: number, questionId: string) => ({
  timestampSeconds,
  replayFromSeconds,
  questionId,
});

describe('adding and editing checkpoints', () => {
  it('adds checkpoints, lists them by time with the question, and audits', async () => {
    const { lesson, q1, q2 } = await setup();
    const late = await checkpoints.create(teacher, lesson.id, at(150, 130, q1.id), ctx);
    await checkpoints.create(teacher, lesson.id, at(60, 45, q2.id), ctx);
    expect(late).toMatchObject({
      timestampSeconds: 150,
      replayFromSeconds: 130,
      questionId: q1.id,
    });
    expect(late.question?.content.prompt).toBe('Q1');
    const list = await checkpoints.list(teacher, lesson.id);
    expect(list.map((c) => [c.timestampSeconds, c.question?.content.prompt])).toEqual([
      [60, 'Q2'],
      [150, 'Q1'],
    ]);
    expect(store.state.audit.filter((e) => e.action === 'checkpoint.created')).toHaveLength(2);
  });

  it('moves a checkpoint, changes its question, and deletes it (audited)', async () => {
    const { lesson, q1, q2 } = await setup();
    const c = await checkpoints.create(teacher, lesson.id, at(150, 130, q1.id), ctx);
    const moved = await checkpoints.update(
      teacher,
      lesson.id,
      c.id,
      { timestampSeconds: 200, replayFromSeconds: 180, questionId: q2.id },
      ctx,
    );
    expect(moved).toMatchObject({
      timestampSeconds: 200,
      replayFromSeconds: 180,
      questionId: q2.id,
    });
    await checkpoints.remove(teacher, lesson.id, c.id, ctx);
    expect(await checkpoints.list(teacher, lesson.id)).toEqual([]);
    const actions = store.state.audit
      .filter((e) => e.action.startsWith('checkpoint.'))
      .map((e) => e.action);
    expect(actions).toEqual(['checkpoint.created', 'checkpoint.updated', 'checkpoint.deleted']);
  });
});

describe('validation: replay-from < timestamp <= duration', () => {
  it('checks the times against each other and the lesson', async () => {
    const { lesson, q1 } = await setup();
    expect(await code(checkpoints.create(teacher, lesson.id, at(150, 150, q1.id), ctx))).toBe(
      '422 INVALID_CHECKPOINT_TIME',
    );
    expect(await code(checkpoints.create(teacher, lesson.id, at(150, 160, q1.id), ctx))).toBe(
      '422 INVALID_CHECKPOINT_TIME',
    );
    expect(await code(checkpoints.create(teacher, lesson.id, at(301, 290, q1.id), ctx))).toBe(
      '422 CHECKPOINT_OUTSIDE_VIDEO',
    );
    expect(await code(checkpoints.create(teacher, lesson.id, at(300, 0, q1.id), ctx))).toBe('OK');
  });

  it('needs the lesson duration; one checkpoint per moment', async () => {
    const { courseId, versionId, m1, lesson, q1, q2 } = await setup();
    const noDuration = await videos.create(
      teacher,
      courseId,
      versionId,
      m1.id,
      { title: 'X' },
      ctx,
    );
    expect(await code(checkpoints.create(teacher, noDuration.id, at(10, 0, q1.id), ctx))).toBe(
      '422 VIDEO_DURATION_REQUIRED',
    );
    await checkpoints.create(teacher, lesson.id, at(150, 130, q1.id), ctx);
    expect(await code(checkpoints.create(teacher, lesson.id, at(150, 100, q2.id), ctx))).toBe(
      '409 CHECKPOINT_TIME_TAKEN',
    );
  });

  it('an edit is checked with the values it keeps', async () => {
    const { lesson, q1 } = await setup();
    const c = await checkpoints.create(teacher, lesson.id, at(150, 130, q1.id), ctx);
    expect(
      await code(checkpoints.update(teacher, lesson.id, c.id, { timestampSeconds: 120 }, ctx)),
    ).toBe('422 INVALID_CHECKPOINT_TIME');
    expect(
      await code(checkpoints.update(teacher, lesson.id, c.id, { replayFromSeconds: 10 }, ctx)),
    ).toBe('OK');
  });

  it('only active questions of this course from an active bank', async () => {
    const { courseId, bankId, lesson, q1, q2 } = await setup();
    const elsewhere = await setup(teacher2);
    expect(
      await code(checkpoints.create(teacher, lesson.id, at(60, 30, elsewhere.q1.id), ctx)),
    ).toBe('422 QUESTION_NOT_AVAILABLE');
    await banks.retireQuestion(teacher, courseId, bankId, q1.id, ctx);
    expect(await code(checkpoints.create(teacher, lesson.id, at(60, 30, q1.id), ctx))).toBe(
      '422 QUESTION_NOT_AVAILABLE',
    );
    await banks.archiveBank(teacher, courseId, bankId, ctx);
    expect(await code(checkpoints.create(teacher, lesson.id, at(60, 30, q2.id), ctx))).toBe(
      '422 QUESTION_NOT_AVAILABLE',
    );
  });

  it('checkpoints of a published version cannot change', async () => {
    const { versionId, lesson, q1 } = await setup();
    const c = await checkpoints.create(teacher, lesson.id, at(60, 30, q1.id), ctx);
    const row = store.state.versions.find((v) => v.id === versionId)!;
    Object.assign(row, {
      status: 'PUBLISHED',
      publishedAt: clock.now(),
      contentHash: 'x'.repeat(64),
    });
    expect(await code(checkpoints.create(teacher, lesson.id, at(90, 30, q1.id), ctx))).toBe(
      '409 VERSION_NOT_EDITABLE',
    );
    expect(
      await code(checkpoints.update(teacher, lesson.id, c.id, { timestampSeconds: 70 }, ctx)),
    ).toBe('409 VERSION_NOT_EDITABLE');
    expect(await code(checkpoints.remove(teacher, lesson.id, c.id, ctx))).toBe(
      '409 VERSION_NOT_EDITABLE',
    );
    expect(await code(checkpoints.list(teacher, lesson.id))).toBe('OK');
  });

  it('a checkpoint is only reachable through its own lesson', async () => {
    const { lesson, other, q1 } = await setup();
    const c = await checkpoints.create(teacher, lesson.id, at(60, 30, q1.id), ctx);
    expect(
      await code(checkpoints.update(teacher, other.id, c.id, { timestampSeconds: 70 }, ctx)),
    ).toBe('404 NOT_FOUND');
    expect(await code(checkpoints.remove(teacher, other.id, c.id, ctx))).toBe('404 NOT_FOUND');
  });

  it('deleting a lesson deletes its checkpoints', async () => {
    const { lesson, q1 } = await setup();
    await checkpoints.create(teacher, lesson.id, at(60, 30, q1.id), ctx);
    await videos.remove(teacher, lesson.id, ctx);
    expect(await code(checkpoints.list(teacher, lesson.id))).toBe('404 NOT_FOUND');
  });
});

describe('who may do what', () => {
  it('a selected-module delegate with "edit quizzes" works only on lessons in scope', async () => {
    const { courseId, versionId, m1, lesson, other, q1 } = await setup();
    await access.grantPermission(
      teacher,
      courseId,
      creator.id,
      { ...flags, scopeType: 'SELECTED_MODULES', courseVersionId: versionId, moduleIds: [m1.id] },
      ctx,
    );
    expect(await code(checkpoints.create(creator, lesson.id, at(60, 30, q1.id), ctx))).toBe('OK');
    expect(await code(checkpoints.create(creator, other.id, at(60, 30, q1.id), ctx))).toBe(
      '404 NOT_FOUND',
    );
    expect(await code(checkpoints.list(creator, other.id))).toBe('404 NOT_FOUND');
  });

  it('without "edit quizzes" a delegate can view but not change; outsiders get 404', async () => {
    const { courseId, lesson, q1 } = await setup();
    await access.grantPermission(
      teacher,
      courseId,
      creator.id,
      { ...flags, canEditQuizzes: false, scopeType: 'ENTIRE_COURSE' },
      ctx,
    );
    expect(await code(checkpoints.list(creator, lesson.id))).toBe('OK');
    expect(await code(checkpoints.create(creator, lesson.id, at(60, 30, q1.id), ctx))).toBe(
      '403 FORBIDDEN',
    );
    expect(
      store.state.audit.some(
        (e) => e.action === 'authz.denied' && e.metadata?.attempted === 'content.edit_quizzes',
      ),
    ).toBe(true);
    for (const outsider of [teacher2, learner, admin]) {
      expect(await code(checkpoints.list(outsider, lesson.id))).toBe('404 NOT_FOUND');
      expect(await code(checkpoints.create(outsider, lesson.id, at(60, 30, q1.id), ctx))).toBe(
        '404 NOT_FOUND',
      );
    }
  });
});
