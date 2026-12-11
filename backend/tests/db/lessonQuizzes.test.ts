/**
 * SCRUM-59 lesson quizzes against the configured DATABASE_URL. Every test runs inside a
 * transaction that is rolled back. Requires migrations up to 20261212100000_lesson_quizzes.
 * Run only on your own database (npm run test:db), never on the shared one.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Prisma } from '../../src/generated/prisma/client.js';
import { AccessService } from '../../src/modules/access/application/accessService.js';
import type { Clock } from '../../src/modules/access/application/ports.js';
import { PrismaAccessStore } from '../../src/modules/access/infrastructure/prismaAccessStore.js';
import type { AuthUser } from '../../src/modules/auth/application/ports.js';
import { CourseService } from '../../src/modules/courses/application/courseService.js';
import { VideoService } from '../../src/modules/courses/application/videoService.js';
import { LessonQuizService } from '../../src/modules/lessonQuizzes/application/lessonQuizService.js';
import { PrismaLessonQuizStore } from '../../src/modules/lessonQuizzes/infrastructure/prismaLessonQuizStore.js';
import { QuestionBankService } from '../../src/modules/questionBanks/application/questionBankService.js';
import { PrismaQuestionBankStore } from '../../src/modules/questionBanks/infrastructure/prismaQuestionBankStore.js';
import type { RoleName } from '../../src/modules/users/domain/roles.js';
import { seedRoles } from '../../src/modules/users/infrastructure/roleRepository.js';
import { toAuthUser } from '../../src/modules/users/infrastructure/prismaUserDirectory.js';
import { createUser } from '../../src/modules/users/infrastructure/userRepository.js';
import { disconnectPrisma, getPrisma } from '../../src/shared/infrastructure/database/prisma.js';
import { asClient, expectDbError, inRollback, testIds } from './helpers.js';

const clock: Clock = { now: () => new Date() };
const ctx = { requestId: 'db-test-lesson-quizzes' };

beforeAll(async () => {
  await seedRoles(getPrisma());
});
afterAll(async () => {
  await disconnectPrisma();
});

async function person(tx: Prisma.TransactionClient, role: RoleName): Promise<AuthUser> {
  const ids = testIds();
  const user = await createUser(tx, {
    email: ids.email,
    fullName: `${role} test`,
    userType: 'STAFF',
    roleName: role,
  });
  return toAuthUser(user);
}

const tf = (prompt: string) => ({
  type: 'TRUE_FALSE' as const,
  prompt,
  topic: null,
  difficulty: 'EASY' as const,
  explanation: null,
  correctAnswer: true,
});

/** A Teacher with an entitlement, a draft course with one lesson and a bank of two questions. */
async function setup(tx: Prisma.TransactionClient) {
  const access = new PrismaAccessStore(() => asClient(tx));
  const accessService = new AccessService(access, clock);
  const courses = new CourseService(access, clock, (db, list) =>
    accessService.permissionViews(db, list),
  );
  const videos = new VideoService(access, clock);
  const banks = new QuestionBankService(
    new PrismaQuestionBankStore(() => asClient(tx), access),
    clock,
  );
  const quizzes = new LessonQuizService(
    new PrismaLessonQuizStore(() => asClient(tx), access),
    clock,
  );
  const admin = await person(tx, 'ADMIN');
  const teacher = await person(tx, 'TEACHER');
  await accessService.grantEntitlement(
    admin,
    teacher.id,
    { canCreateCourse: true, canPublishCourse: true, activate: true, reason: 'db quiz test' },
    ctx,
  );
  const course = await courses.create(teacher, { title: 'Quiz DB course' }, ctx);
  const versionId = course.draftVersionId!;
  const m = await courses.createModule(teacher, course.id, versionId, { title: 'M1' }, ctx);
  const lesson = await videos.create(teacher, course.id, versionId, m.id, { title: 'Intro' }, ctx);
  const bank = await banks.createBank(teacher, course.id, { name: 'Bank' }, ctx);
  const q1 = await banks.createQuestion(teacher, course.id, bank.id, tf('Q1'), ctx);
  const q2 = await banks.createQuestion(teacher, course.id, bank.id, tf('Q2'), ctx);
  return { courses, videos, banks, quizzes, teacher, course, versionId, lesson, bank, q1, q2 };
}

describe('lesson quizzes (rolled back)', () => {
  it('saves and reorders PRE and POST quizzes through PostgreSQL, with audit', async () => {
    await inRollback(async (tx) => {
      const { quizzes, teacher, lesson, q1, q2 } = await setup(tx);
      await quizzes.replace(teacher, lesson.id, 'PRE', [q2.id, q1.id], ctx);
      await quizzes.replace(teacher, lesson.id, 'POST', [q1.id], ctx);
      const view = await quizzes.replace(teacher, lesson.id, 'PRE', [q1.id, q2.id], ctx);
      expect(view.pre.map((i) => [i.content.prompt, i.order])).toEqual([
        ['Q1', 1],
        ['Q2', 2],
      ]);
      expect(view.post.map((i) => i.content.prompt)).toEqual(['Q1']);
      expect(
        await tx.auditEvent.count({
          where: { requestId: ctx.requestId, action: 'lesson_quiz.updated' },
        }),
      ).toBe(3);
    });
  });

  it('unique question and position per quiz; at most 20 positions', async () => {
    await inRollback(async (tx) => {
      const { teacher, lesson, q1, q2 } = await setup(tx);
      const row = (questionId: string, sequenceOrder: number) => ({
        videoId: lesson.id,
        kind: 'PRE' as const,
        questionId,
        sequenceOrder,
        createdById: teacher.id,
      });
      await tx.lessonQuizQuestion.create({ data: row(q1.id, 1) });
      await expectDbError(tx, () => tx.lessonQuizQuestion.create({ data: row(q1.id, 2) }));
      await expectDbError(tx, () => tx.lessonQuizQuestion.create({ data: row(q2.id, 1) }));
      await expectDbError(tx, () => tx.lessonQuizQuestion.create({ data: row(q2.id, 21) }));
      // The same question may be in the POST quiz too.
      await tx.lessonQuizQuestion.create({ data: { ...row(q1.id, 1), kind: 'POST' } });
    });
  });

  it('lesson_quiz_guard: same course, no retired questions, draft versions only', async () => {
    await inRollback(async (tx) => {
      const { banks, teacher, course, versionId, lesson, bank, q1, q2 } = await setup(tx);
      const other = await setup(tx);
      const add = (questionId: string, kind: 'PRE' | 'POST' = 'PRE') =>
        tx.lessonQuizQuestion.create({
          data: { videoId: lesson.id, kind, questionId, sequenceOrder: 1, createdById: teacher.id },
        });
      await expectDbError(tx, () => add(other.q1.id));
      await banks.retireQuestion(teacher, course.id, bank.id, q2.id, ctx);
      await expectDbError(tx, () => add(q2.id));
      const kept = await add(q1.id);

      await tx.courseVersion.update({
        where: { id: versionId },
        data: { status: 'PUBLISHED', publishedAt: new Date(), contentHash: 'e'.repeat(64) },
      });
      await expectDbError(tx, () => add(q1.id, 'POST'));
      await expectDbError(tx, () => tx.lessonQuizQuestion.delete({ where: { id: kept.id } }));
      expect(await tx.lessonQuizQuestion.count({ where: { videoId: lesson.id } })).toBe(1);
    });
  });

  it('deleting a draft lesson deletes its quiz questions', async () => {
    await inRollback(async (tx) => {
      const { quizzes, videos, teacher, lesson, q1 } = await setup(tx);
      await quizzes.replace(teacher, lesson.id, 'PRE', [q1.id], ctx);
      await videos.remove(teacher, lesson.id, ctx);
      expect(await tx.lessonQuizQuestion.count({ where: { videoId: lesson.id } })).toBe(0);
    });
  });
});
