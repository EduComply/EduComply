/**
 * SCRUM-18 question banks against PostgreSQL: the Prisma adapter end to end, and the schema
 * rules (answer keys per type, append-only revisions, no deletes, one-way archive and retire,
 * course-scoped composite keys). Every test runs in a transaction that is rolled back.
 * Requires migration 20261211000000_question_bank.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Prisma } from '../../src/generated/prisma/client.js';
import { AccessService } from '../../src/modules/access/application/accessService.js';
import type { Clock } from '../../src/modules/access/application/ports.js';
import { PrismaAccessStore } from '../../src/modules/access/infrastructure/prismaAccessStore.js';
import type { AuthUser } from '../../src/modules/auth/application/ports.js';
import { CourseService } from '../../src/modules/courses/application/courseService.js';
import { QuestionBankService } from '../../src/modules/questionBanks/application/questionBankService.js';
import { PrismaQuestionBankStore } from '../../src/modules/questionBanks/infrastructure/prismaQuestionBankStore.js';
import type { RoleName } from '../../src/modules/users/domain/roles.js';
import { seedRoles } from '../../src/modules/users/infrastructure/roleRepository.js';
import { toAuthUser } from '../../src/modules/users/infrastructure/prismaUserDirectory.js';
import { createUser } from '../../src/modules/users/infrastructure/userRepository.js';
import { toHttpError } from '../../src/shared/infrastructure/database/errors.js';
import { disconnectPrisma, getPrisma } from '../../src/shared/infrastructure/database/prisma.js';
import { asClient, expectDbError, inRollback, testIds } from './helpers.js';

const clock: Clock = { now: () => new Date() };
const ctx = { requestId: 'db-test-question-bank' };

beforeAll(async () => {
  await seedRoles(getPrisma());
});
afterAll(async () => {
  await disconnectPrisma();
});

async function person(tx: Prisma.TransactionClient, role: RoleName): Promise<AuthUser> {
  const ids = testIds();
  return toAuthUser(
    await createUser(tx, {
      email: ids.email,
      fullName: `${role} test`,
      userType: 'STAFF',
      roleName: role,
    }),
  );
}

function services(tx: Prisma.TransactionClient) {
  const store = new PrismaAccessStore(() => asClient(tx));
  const access = new AccessService(store, clock);
  const courses = new CourseService(store, clock, (db, list) => access.permissionViews(db, list));
  const banks = new QuestionBankService(
    new PrismaQuestionBankStore(() => asClient(tx), store),
    clock,
  );
  return { access, courses, banks };
}

/** Entitled Teacher with a course. */
async function ownedCourse(tx: Prisma.TransactionClient) {
  const { access, courses, banks } = services(tx);
  const admin = await person(tx, 'ADMIN');
  const teacher = await person(tx, 'TEACHER');
  await access.grantEntitlement(
    admin,
    teacher.id,
    { canCreateCourse: true, canPublishCourse: true, activate: true, reason: 'db test grant' },
    ctx,
  );
  const course = await courses.create(teacher, { title: 'Bank course' }, ctx);
  return { access, courses, banks, admin, teacher, course };
}

const single = {
  type: 'SINGLE_CHOICE' as const,
  prompt: 'Pick the safe option',
  topic: 'Safety',
  difficulty: 'EASY' as const,
  explanation: null,
  options: [
    { text: 'Safe', isCorrect: true, feedback: null },
    { text: 'Unsafe', isCorrect: false, feedback: 'No.' },
  ],
};

const opt = (text: string, isCorrect: boolean, extra: object = {}) => ({
  id: randomUUID(),
  text,
  isCorrect,
  feedback: null,
  ...extra,
});

describe('PrismaQuestionBankStore through the use cases (rolled back)', () => {
  it('bank and question lifecycle, filters, stats and audit in the same transaction', async () => {
    await inRollback(async (tx) => {
      const { banks, teacher, course } = await ownedCourse(tx);
      const bank = await banks.createBank(teacher, course.id, { name: 'Safety' }, ctx);
      expect(bank).toMatchObject({ courseId: course.id, status: 'ACTIVE', questionCount: 0 });

      const q1 = await banks.createQuestion(teacher, course.id, bank.id, single, ctx);
      const q2 = await banks.createQuestion(
        teacher,
        course.id,
        bank.id,
        {
          type: 'TRUE_FALSE',
          prompt: 'Exits may be blocked.',
          topic: null,
          difficulty: 'HARD',
          explanation: 'Never.',
          correctAnswer: false,
        },
        ctx,
      );
      await banks.createQuestion(
        teacher,
        course.id,
        bank.id,
        {
          type: 'MULTIPLE_CHOICE',
          prompt: 'PPE?',
          topic: 'safety',
          difficulty: 'EASY',
          explanation: null,
          options: [
            { text: 'Gloves', isCorrect: true, feedback: null },
            { text: 'Mask', isCorrect: true, feedback: null },
            { text: 'Pen', isCorrect: false, feedback: null },
          ],
        },
        ctx,
      );
      expect(q2.options.map((o) => [o.text, o.isCorrect])).toEqual([
        ['True', false],
        ['False', true],
      ]);

      const easySafety = await banks.listQuestions(teacher, course.id, bank.id, {
        topic: 'SAFETY',
        difficulty: 'EASY',
        includeRetired: false,
        limit: 10,
      });
      expect(easySafety.data).toHaveLength(2);
      const tf = await banks.listQuestions(teacher, course.id, bank.id, {
        type: 'TRUE_FALSE',
        includeRetired: false,
        limit: 10,
      });
      expect(tf.data.map((q) => q.id)).toEqual([q2.id]);
      const page1 = await banks.listQuestions(teacher, course.id, bank.id, {
        includeRetired: false,
        limit: 2,
      });
      const page2 = await banks.listQuestions(teacher, course.id, bank.id, {
        includeRetired: false,
        limit: 2,
        cursor: page1.page.nextCursor!,
      });
      expect([...page1.data, ...page2.data].map((q) => q.id).at(-1)).toBe(q1.id);

      const revised = await banks.reviseQuestion(
        teacher,
        course.id,
        bank.id,
        q1.id,
        { ...single, difficulty: 'MEDIUM', baseRevision: 1 },
        ctx,
      );
      expect(revised).toMatchObject({ revision: 2, difficulty: 'MEDIUM' });
      await expect(
        banks.reviseQuestion(
          teacher,
          course.id,
          bank.id,
          q1.id,
          { ...single, baseRevision: 1 },
          ctx,
        ),
      ).rejects.toMatchObject({ status: 409, code: 'STALE_REVISION' });
      const stored = await tx.questionRevision.findMany({
        where: { questionId: q1.id },
        orderBy: { revisionNumber: 'asc' },
      });
      expect(stored.map((r) => [r.revisionNumber, r.difficulty])).toEqual([
        [1, 'EASY'],
        [2, 'MEDIUM'],
      ]);

      await banks.retireQuestion(teacher, course.id, bank.id, q2.id, ctx);
      const detail = await banks.getBank(teacher, course.id, bank.id);
      expect(detail).toMatchObject({
        questionCount: 2,
        editable: true,
        stats: { byDifficulty: { EASY: 1, MEDIUM: 1, HARD: 0 } },
      });
      expect(detail.stats.byTopic.reduce((n, t) => n + t.count, 0)).toBe(2);

      await banks.archiveBank(teacher, course.id, bank.id, ctx);
      await expect(
        banks.createQuestion(teacher, course.id, bank.id, single, ctx),
      ).rejects.toMatchObject({ status: 409, code: 'BANK_ARCHIVED' });

      // Deferred "current revision exists" constraint holds at commit time.
      await tx.$executeRawUnsafe('SET CONSTRAINTS ALL IMMEDIATE');

      const actions = await tx.auditEvent.findMany({
        where: {
          requestId: ctx.requestId,
          actorId: teacher.id,
          targetType: { in: ['question_bank', 'question'] },
        },
        orderBy: { id: 'asc' },
        select: { action: true },
      });
      expect(actions.map((a) => a.action)).toEqual([
        'question_bank.created',
        'question.created',
        'question.created',
        'question.created',
        'question.revised',
        'question.retired',
        'question_bank.archived',
      ]);
    });
  });

  it('a delegated ENTIRE_COURSE creator with "edit quizzes" writes; a SELECTED_MODULES one cannot', async () => {
    await inRollback(async (tx) => {
      const { access, courses, banks, teacher, course } = await ownedCourse(tx);
      const bank = await banks.createBank(teacher, course.id, { name: 'Delegated' }, ctx);
      const whole = await person(tx, 'COURSE_CREATOR');
      const scoped = await person(tx, 'COURSE_CREATOR');
      const flags = { canView: true, canEditVideos: false, canEditQuizzes: true, canSubmit: false };
      await access.grantPermission(
        teacher,
        course.id,
        whole.id,
        { ...flags, scopeType: 'ENTIRE_COURSE' },
        ctx,
      );
      const m = await courses.createModule(
        teacher,
        course.id,
        course.draftVersionId!,
        { title: 'M' },
        ctx,
      );
      await access.grantPermission(
        teacher,
        course.id,
        scoped.id,
        {
          ...flags,
          scopeType: 'SELECTED_MODULES',
          courseVersionId: course.draftVersionId!,
          moduleIds: [m.id],
        },
        ctx,
      );
      const q = await banks.createQuestion(whole, course.id, bank.id, single, ctx);
      expect(q.createdBy?.id).toBe(whole.id);
      await expect(
        banks.createQuestion(scoped, course.id, bank.id, single, ctx),
      ).rejects.toMatchObject({
        status: 403,
      });
      await expect(
        banks.listQuestions(scoped, course.id, bank.id, { includeRetired: false, limit: 5 }),
      ).rejects.toMatchObject({ status: 403 });
    });
  });

  it('a concurrent duplicate bank name maps to 409 BANK_NAME_TAKEN (partial unique index)', async () => {
    await inRollback(async (tx) => {
      const { teacher, course } = await ownedCourse(tx);
      await tx.questionBank.create({
        data: { courseId: course.id, name: 'Dup', createdById: teacher.id },
      });
      const store = new PrismaQuestionBankStore(
        () => asClient(tx),
        new PrismaAccessStore(() => asClient(tx)),
      );
      await tx.$executeRawUnsafe('SAVEPOINT dup');
      const err = await store
        .transaction((t) =>
          t.insertBank({
            courseId: course.id,
            name: 'dUP',
            description: null,
            createdById: teacher.id,
          }),
        )
        .catch((e: unknown) => e);
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT dup');
      expect(err).toMatchObject({ status: 409, code: 'BANK_NAME_TAKEN' });
    });
  });
});

describe('question bank schema rules (rolled back)', () => {
  /** A bank with one valid question (revision 1), inserted directly. */
  async function fixture(tx: Prisma.TransactionClient) {
    const teacher = await person(tx, 'TEACHER');
    const course = await tx.course.create({
      data: {
        ownerId: teacher.id,
        createdById: teacher.id,
        courseCode: `QB-${randomUUID().slice(0, 8).toUpperCase()}`,
        title: 'C',
      },
    });
    const bank = await tx.questionBank.create({
      data: { courseId: course.id, name: 'B', createdById: teacher.id },
    });
    const question = await tx.question.create({
      data: { bankId: bank.id, courseId: course.id, currentRevision: 1, createdById: teacher.id },
    });
    await tx.questionRevision.create({
      data: {
        questionId: question.id,
        revisionNumber: 1,
        type: 'SINGLE_CHOICE',
        prompt: 'P',
        difficulty: 'EASY',
        options: [opt('A', true), opt('B', false)],
        createdById: teacher.id,
      },
    });
    return { teacher, course, bank, question };
  }

  const revision = (
    tx: Prisma.TransactionClient,
    questionId: string,
    createdById: string,
    over: Partial<Prisma.QuestionRevisionUncheckedCreateInput> = {},
  ) =>
    tx.questionRevision.create({
      data: {
        questionId,
        revisionNumber: 2,
        type: 'SINGLE_CHOICE',
        prompt: 'P2',
        difficulty: 'MEDIUM',
        options: [opt('A', true), opt('B', false)],
        createdById,
        ...over,
      },
    });

  it.each([
    ['single choice with two correct', 'SINGLE_CHOICE', [opt('A', true), opt('B', true)]],
    ['single choice with none correct', 'SINGLE_CHOICE', [opt('A', false), opt('B', false)]],
    ['multiple choice with none correct', 'MULTIPLE_CHOICE', [opt('A', false), opt('B', false)]],
    ['true/false with other texts', 'TRUE_FALSE', [opt('Yes', true), opt('No', false)]],
    ['true/false in the wrong order', 'TRUE_FALSE', [opt('False', true), opt('True', false)]],
    ['one option', 'MULTIPLE_CHOICE', [opt('A', true)]],
    ['nine options', 'MULTIPLE_CHOICE', Array.from({ length: 9 }, (_, i) => opt(`O${i}`, i === 0))],
    ['duplicate texts', 'MULTIPLE_CHOICE', [opt('A', true), opt(' a', false)]],
    [
      'duplicate ids',
      'MULTIPLE_CHOICE',
      [
        { ...opt('A', true), id: 'same' },
        { ...opt('B', true), id: 'same' },
      ],
    ],
    ['an unknown option field', 'MULTIPLE_CHOICE', [opt('A', true, { score: 5 }), opt('B', false)]],
    [
      'a non-boolean answer flag',
      'MULTIPLE_CHOICE',
      [{ ...opt('A', true), isCorrect: 'yes' }, opt('B', false)],
    ],
    ['a blank option text', 'MULTIPLE_CHOICE', [opt('  ', true), opt('B', false)]],
    ['options that are not an array', 'MULTIPLE_CHOICE', { a: 1 }],
  ])('rejects a revision with %s', async (_label, type, options) => {
    await inRollback(async (tx) => {
      const { teacher, question } = await fixture(tx);
      const err = await expectDbError(tx, () =>
        revision(tx, question.id, teacher.id, {
          type: type as 'SINGLE_CHOICE',
          options: options as Prisma.InputJsonValue,
        }),
      );
      expect(String(err)).toContain('question_revision_options_chk');
      expect(toHttpError(err)?.status).toBe(409);
    });
  });

  it('accepts a valid true/false revision and numbers revisions consecutively', async () => {
    await inRollback(async (tx) => {
      const { teacher, question } = await fixture(tx);
      await revision(tx, question.id, teacher.id, {
        type: 'TRUE_FALSE',
        options: [opt('True', false), opt('False', true)],
      });
      const gap = await expectDbError(tx, () =>
        revision(tx, question.id, teacher.id, { revisionNumber: 4 }),
      );
      expect(String(gap)).toContain('numbered consecutively');
    });
  });

  it('revisions are append-only; questions and banks are never deleted', async () => {
    await inRollback(async (tx) => {
      const { teacher, bank, question } = await fixture(tx);
      for (const attempt of [
        () =>
          tx.$executeRaw`UPDATE "question_revision" SET prompt = 'changed' WHERE question_id = ${question.id}::uuid`,
        () =>
          tx.$executeRaw`DELETE FROM "question_revision" WHERE question_id = ${question.id}::uuid`,
        () => tx.$executeRaw`DELETE FROM "question" WHERE id = ${question.id}::uuid`,
        () => tx.$executeRaw`DELETE FROM "question_bank" WHERE id = ${bank.id}::uuid`,
        () =>
          tx.$executeRaw`UPDATE "question" SET current_revision = 0 WHERE id = ${question.id}::uuid`,
      ]) {
        await expectDbError(tx, attempt);
      }
      // A forward move must name an existing revision (deferred check at commit).
      await tx.$executeRaw`UPDATE "question" SET current_revision = 2 WHERE id = ${question.id}::uuid`;
      const err = await expectDbError(tx, () =>
        tx.$executeRawUnsafe('SET CONSTRAINTS ALL IMMEDIATE'),
      );
      expect(String(err)).toContain('has no revision 2');
      expect(teacher.id).toBeTruthy();
    });
  });

  it('a question cannot sit in a bank of another course (composite key)', async () => {
    await inRollback(async (tx) => {
      const a = await fixture(tx);
      const b = await fixture(tx);
      await expectDbError(tx, () =>
        tx.question.create({
          data: {
            bankId: a.bank.id,
            courseId: b.course.id,
            currentRevision: 1,
            createdById: a.teacher.id,
          },
        }),
      );
      await expectDbError(
        tx,
        () =>
          tx.$executeRaw`UPDATE "question_bank" SET course_id = ${b.course.id}::uuid WHERE id = ${a.bank.id}::uuid`,
      );
    });
  });

  it('retiring and archiving are one-way and make the rows read-only', async () => {
    await inRollback(async (tx) => {
      const { teacher, bank, question } = await fixture(tx);
      await tx.question.update({
        where: { id: question.id },
        data: { retiredAt: new Date(), retiredById: teacher.id },
      });
      await expectDbError(tx, () => revision(tx, question.id, teacher.id));
      await expectDbError(tx, () =>
        tx.question.update({
          where: { id: question.id },
          data: { retiredAt: null, retiredById: null },
        }),
      );

      await tx.questionBank.update({
        where: { id: bank.id },
        data: { archivedAt: new Date(), archivedById: teacher.id },
      });
      await expectDbError(tx, () =>
        tx.questionBank.update({ where: { id: bank.id }, data: { name: 'X' } }),
      );
      await expectDbError(tx, () =>
        tx.questionBank.update({
          where: { id: bank.id },
          data: { archivedAt: null, archivedById: null },
        }),
      );
      await expectDbError(tx, () =>
        tx.question.create({
          data: {
            bankId: bank.id,
            courseId: bank.courseId,
            currentRevision: 1,
            createdById: teacher.id,
          },
        }),
      );
      // Archived names can be reused; active names are unique per course (case-insensitive).
      await tx.questionBank.create({
        data: { courseId: bank.courseId, name: 'b', createdById: teacher.id },
      });
      await expectDbError(tx, () =>
        tx.questionBank.create({
          data: { courseId: bank.courseId, name: 'B', createdById: teacher.id },
        }),
      );
    });
  });

  it('archived courses get no new banks; banks start active', async () => {
    await inRollback(async (tx) => {
      const { teacher, course } = await fixture(tx);
      await expectDbError(tx, () =>
        tx.questionBank.create({
          data: {
            courseId: course.id,
            name: 'Pre-archived',
            createdById: teacher.id,
            archivedAt: new Date(),
            archivedById: teacher.id,
          },
        }),
      );
      await tx.course.update({
        where: { id: course.id },
        data: { status: 'ARCHIVED', archivedAt: new Date() },
      });
      const err = await expectDbError(tx, () =>
        tx.questionBank.create({
          data: { courseId: course.id, name: 'Late', createdById: teacher.id },
        }),
      );
      expect(String(err)).toContain('archived course');
    });
  });
});
