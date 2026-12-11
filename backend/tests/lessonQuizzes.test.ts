/**
 * SCRUM-59 pre-video and post-video quizzes: use cases with the in-memory stores (MOCKS of
 * PostgreSQL with the same invariants), using real SCRUM-18 question banks. HTTP mapping:
 * tests/lessonQuizzesHttp.test.ts; database rules: tests/db/lessonQuizzes.test.ts.
 */
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { AccessService } from '../src/modules/access/application/accessService.js';
import type { Clock } from '../src/modules/access/application/ports.js';
import type { AuthUser } from '../src/modules/auth/application/ports.js';
import { CourseService } from '../src/modules/courses/application/courseService.js';
import { VideoService } from '../src/modules/courses/application/videoService.js';
import { LessonQuizService } from '../src/modules/lessonQuizzes/application/lessonQuizService.js';
import { QuestionBankService } from '../src/modules/questionBanks/application/questionBankService.js';
import type { StoredRoleName } from '../src/modules/users/domain/roles.js';
import { MemoryAccess } from './support/memoryAccess.js';
import { MemoryLessonQuiz } from './support/memoryLessonQuiz.js';
import { MemoryQuestionBank } from './support/memoryQuestionBank.js';

const clock: Clock = { now: () => new Date('2026-12-12T10:00:00.000Z') };
const ctx = { requestId: 'req-quizzes' };
const flags = { canView: true, canEditVideos: true, canEditQuizzes: true, canSubmit: true };

let users: Map<string, AuthUser>;
let store: MemoryAccess;
let access: AccessService;
let courses: CourseService;
let videos: VideoService;
let banks: QuestionBankService;
let quizzes: LessonQuizService;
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
  access = new AccessService(store, clock);
  courses = new CourseService(store, clock, (db, list) => access.permissionViews(db, list));
  videos = new VideoService(store, clock);
  banks = new QuestionBankService(bankStore, clock);
  quizzes = new LessonQuizService(new MemoryLessonQuiz(store, bankStore), clock);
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

const tf = (prompt: string, correctAnswer = true) => ({
  type: 'TRUE_FALSE' as const,
  prompt,
  topic: 'Respect',
  difficulty: 'EASY' as const,
  explanation: 'Because policy says so.',
  correctAnswer,
});

/** A draft course: modules M1 and M2, a lesson in each, a bank with three questions. */
async function setup(owner: AuthUser = teacher) {
  const course = await courses.create(owner, { title: 'Respect at Work' }, ctx);
  const versionId = course.draftVersionId!;
  const m1 = await courses.createModule(owner, course.id, versionId, { title: 'M1' }, ctx);
  const m2 = await courses.createModule(owner, course.id, versionId, { title: 'M2' }, ctx);
  const lesson = await videos.create(owner, course.id, versionId, m1.id, { title: 'Intro' }, ctx);
  const other = await videos.create(owner, course.id, versionId, m2.id, { title: 'Other' }, ctx);
  const bank = await banks.createBank(owner, course.id, { name: 'Main bank' }, ctx);
  const q = [];
  for (const prompt of ['Q1', 'Q2', 'Q3']) {
    q.push(await banks.createQuestion(owner, course.id, bank.id, tf(prompt), ctx));
  }
  return { courseId: course.id, versionId, m1, m2, lesson, other, bankId: bank.id, q };
}

describe('configuring PRE and POST quizzes', () => {
  it('saves each quiz in order, shows answer keys to staff, and audits', async () => {
    const { lesson, q } = await setup();
    const saved = await quizzes.replace(teacher, lesson.id, 'PRE', [q[2]!.id, q[0]!.id], ctx);
    expect(saved.pre.map((i) => [i.content.prompt, i.order])).toEqual([
      ['Q3', 1],
      ['Q1', 2],
    ]);
    expect(saved.post).toEqual([]);
    expect(saved.pre[0]!.content.options.some((o) => o.isCorrect)).toBe(true);

    await quizzes.replace(teacher, lesson.id, 'POST', [q[0]!.id, q[1]!.id, q[2]!.id], ctx);
    const view = await quizzes.get(teacher, lesson.id);
    expect(view.pre.map((i) => i.content.prompt)).toEqual(['Q3', 'Q1']);
    expect(view.post.map((i) => i.content.prompt)).toEqual(['Q1', 'Q2', 'Q3']);

    const events = store.state.audit.filter((e) => e.action === 'lesson_quiz.updated');
    expect(events).toHaveLength(2);
    expect(events[1]!.metadata).toMatchObject({ kind: 'POST', previousQuestionIds: [] });
  });

  it('reordering and clearing replace the whole quiz', async () => {
    const { lesson, q } = await setup();
    await quizzes.replace(teacher, lesson.id, 'PRE', [q[0]!.id, q[1]!.id], ctx);
    const reordered = await quizzes.replace(teacher, lesson.id, 'PRE', [q[1]!.id, q[0]!.id], ctx);
    expect(reordered.pre.map((i) => i.content.prompt)).toEqual(['Q2', 'Q1']);
    const cleared = await quizzes.replace(teacher, lesson.id, 'PRE', [], ctx);
    expect(cleared.pre).toEqual([]);
  });

  it('learner preview has prompts and option texts only, never the answer key', async () => {
    const { lesson, q } = await setup();
    await quizzes.replace(teacher, lesson.id, 'POST', [q[0]!.id], ctx);
    const preview = await quizzes.preview(teacher, lesson.id);
    expect(preview.post).toHaveLength(1);
    const json = JSON.stringify(preview);
    expect(json).not.toContain('isCorrect');
    expect(json).not.toContain('explanation');
    expect(json).not.toContain('Because policy says so.');
    expect(preview.post[0]!.options.map((o) => o.text)).toEqual(['True', 'False']);
  });
});

describe('rules', () => {
  it('rejects duplicates, more than 20 questions, and questions of another course', async () => {
    const { lesson, q } = await setup();
    expect(await code(quizzes.replace(teacher, lesson.id, 'PRE', [q[0]!.id, q[0]!.id], ctx))).toBe(
      '422 DUPLICATE_QUESTION',
    );
    const many = Array.from({ length: 21 }, () => randomUUID());
    expect(await code(quizzes.replace(teacher, lesson.id, 'PRE', many, ctx))).toBe(
      '422 TOO_MANY_QUESTIONS',
    );
    const elsewhere = await setup(teacher2);
    expect(await code(quizzes.replace(teacher, lesson.id, 'PRE', [elsewhere.q[0]!.id], ctx))).toBe(
      '422 QUESTION_NOT_AVAILABLE',
    );
    expect(await code(quizzes.replace(teacher, lesson.id, 'PRE', [randomUUID()], ctx))).toBe(
      '422 QUESTION_NOT_AVAILABLE',
    );
  });

  it('retired questions and archived banks cannot be added; already chosen ones stay visible', async () => {
    const { courseId, bankId, lesson, q } = await setup();
    await quizzes.replace(teacher, lesson.id, 'PRE', [q[0]!.id], ctx);
    await banks.retireQuestion(teacher, courseId, bankId, q[0]!.id, ctx);
    const view = await quizzes.get(teacher, lesson.id);
    expect(view.pre[0]).toMatchObject({ retired: true });
    expect(await code(quizzes.replace(teacher, lesson.id, 'PRE', [q[0]!.id], ctx))).toBe(
      '422 QUESTION_NOT_AVAILABLE',
    );
    await banks.archiveBank(teacher, courseId, bankId, ctx);
    expect(await code(quizzes.replace(teacher, lesson.id, 'POST', [q[1]!.id], ctx))).toBe(
      '422 QUESTION_NOT_AVAILABLE',
    );
  });

  it('quizzes of a published version cannot change (409 VERSION_NOT_EDITABLE)', async () => {
    const { versionId, lesson, q } = await setup();
    const row = store.state.versions.find((v) => v.id === versionId)!;
    Object.assign(row, {
      status: 'PUBLISHED',
      publishedAt: clock.now(),
      contentHash: 'x'.repeat(64),
    });
    expect(await code(quizzes.replace(teacher, lesson.id, 'PRE', [q[0]!.id], ctx))).toBe(
      '409 VERSION_NOT_EDITABLE',
    );
    expect(await code(quizzes.get(teacher, lesson.id))).toBe('OK');
  });
});

describe('who may do what', () => {
  it('a selected-module delegate with "edit quizzes" edits only lessons in their modules', async () => {
    const { courseId, versionId, m1, lesson, other, q } = await setup();
    await access.grantPermission(
      teacher,
      courseId,
      creator.id,
      { ...flags, scopeType: 'SELECTED_MODULES', courseVersionId: versionId, moduleIds: [m1.id] },
      ctx,
    );
    expect(await code(quizzes.replace(creator, lesson.id, 'PRE', [q[0]!.id], ctx))).toBe('OK');
    expect(await code(quizzes.replace(creator, other.id, 'PRE', [q[0]!.id], ctx))).toBe(
      '404 NOT_FOUND',
    );
    expect(await code(quizzes.get(creator, other.id))).toBe('404 NOT_FOUND');
    expect(
      store.state.audit.some(
        (e) => e.action === 'authz.denied' && e.metadata?.attempted === 'content.edit_quizzes',
      ),
    ).toBe(true);
  });

  it('a delegate without "edit quizzes" can view but not change', async () => {
    const { courseId, lesson, q } = await setup();
    await access.grantPermission(
      teacher,
      courseId,
      creator.id,
      { ...flags, canEditQuizzes: false, scopeType: 'ENTIRE_COURSE' },
      ctx,
    );
    expect(await code(quizzes.get(creator, lesson.id))).toBe('OK');
    expect(await code(quizzes.replace(creator, lesson.id, 'PRE', [q[0]!.id], ctx))).toBe(
      '403 FORBIDDEN',
    );
  });

  it('another Teacher, a learner and the Admin get 404; a revoked entitlement stops edits', async () => {
    const { lesson, q } = await setup();
    for (const outsider of [teacher2, learner, admin]) {
      expect(await code(quizzes.get(outsider, lesson.id))).toBe('404 NOT_FOUND');
      expect(await code(quizzes.replace(outsider, lesson.id, 'PRE', [q[0]!.id], ctx))).toBe(
        '404 NOT_FOUND',
      );
    }
    const ent = store.state.entitlements.find((e) => e.userId === teacher.id)!;
    ent.status = 'REVOKED';
    ent.revokedAt = clock.now();
    expect(await code(quizzes.replace(teacher, lesson.id, 'PRE', [q[0]!.id], ctx))).toBe(
      '403 ENTITLEMENT_REQUIRED',
    );
    expect(await code(quizzes.get(teacher, lesson.id))).toBe('OK');
  });
});
