/**
 * SCRUM-60 video checkpoints against the configured DATABASE_URL. Every test runs inside a
 * transaction that is rolled back. Requires migrations up to 20261212200000_video_checkpoints.
 * Run only on your own database (npm run test:db), never on the shared one.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Prisma } from '../../src/generated/prisma/client.js';
import { AccessService } from '../../src/modules/access/application/accessService.js';
import type { Clock } from '../../src/modules/access/application/ports.js';
import { PrismaAccessStore } from '../../src/modules/access/infrastructure/prismaAccessStore.js';
import type { AuthUser } from '../../src/modules/auth/application/ports.js';
import { CheckpointService } from '../../src/modules/checkpoints/application/checkpointService.js';
import { PrismaCheckpointStore } from '../../src/modules/checkpoints/infrastructure/prismaCheckpointStore.js';
import { CourseService } from '../../src/modules/courses/application/courseService.js';
import { VideoService } from '../../src/modules/courses/application/videoService.js';
import { QuestionBankService } from '../../src/modules/questionBanks/application/questionBankService.js';
import { PrismaQuestionBankStore } from '../../src/modules/questionBanks/infrastructure/prismaQuestionBankStore.js';
import type { RoleName } from '../../src/modules/users/domain/roles.js';
import { seedRoles } from '../../src/modules/users/infrastructure/roleRepository.js';
import { toAuthUser } from '../../src/modules/users/infrastructure/prismaUserDirectory.js';
import { createUser } from '../../src/modules/users/infrastructure/userRepository.js';
import { disconnectPrisma, getPrisma } from '../../src/shared/infrastructure/database/prisma.js';
import { asClient, expectDbError, inRollback, testIds } from './helpers.js';

const clock: Clock = { now: () => new Date() };
const ctx = { requestId: 'db-test-checkpoints' };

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

/** A Teacher with an entitlement, a draft course with a 300 s lesson and a bank of 2. */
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
  const checkpoints = new CheckpointService(
    new PrismaCheckpointStore(() => asClient(tx), access),
    clock,
  );
  const admin = await person(tx, 'ADMIN');
  const teacher = await person(tx, 'TEACHER');
  await accessService.grantEntitlement(
    admin,
    teacher.id,
    { canCreateCourse: true, canPublishCourse: true, activate: true, reason: 'db checkpoint test' },
    ctx,
  );
  const course = await courses.create(teacher, { title: 'Checkpoint DB course' }, ctx);
  const versionId = course.draftVersionId!;
  const m = await courses.createModule(teacher, course.id, versionId, { title: 'M1' }, ctx);
  const lesson = await videos.create(
    teacher,
    course.id,
    versionId,
    m.id,
    { title: 'Intro', durationSeconds: 300 },
    ctx,
  );
  const bank = await banks.createBank(teacher, course.id, { name: 'Bank' }, ctx);
  const q1 = await banks.createQuestion(teacher, course.id, bank.id, tf('Q1'), ctx);
  const q2 = await banks.createQuestion(teacher, course.id, bank.id, tf('Q2'), ctx);
  return { videos, banks, checkpoints, teacher, course, versionId, lesson, bank, q1, q2 };
}

describe('video checkpoints (rolled back)', () => {
  it('adds, moves and deletes checkpoints through PostgreSQL, with audit', async () => {
    await inRollback(async (tx) => {
      const { checkpoints, teacher, lesson, q1, q2 } = await setup(tx);
      const a = await checkpoints.create(
        teacher,
        lesson.id,
        { timestampSeconds: 150, replayFromSeconds: 130, questionId: q1.id },
        ctx,
      );
      await checkpoints.create(
        teacher,
        lesson.id,
        { timestampSeconds: 60, replayFromSeconds: 40, questionId: q2.id },
        ctx,
      );
      await checkpoints.update(teacher, lesson.id, a.id, { timestampSeconds: 200 }, ctx);
      const list = await checkpoints.list(teacher, lesson.id);
      expect(list.map((c) => [c.timestampSeconds, c.question?.content.prompt])).toEqual([
        [60, 'Q2'],
        [200, 'Q1'],
      ]);
      await checkpoints.remove(teacher, lesson.id, a.id, ctx);
      const actions = await tx.auditEvent.findMany({
        where: { requestId: ctx.requestId, action: { startsWith: 'checkpoint.' } },
        orderBy: { id: 'asc' },
        select: { action: true },
      });
      expect(actions.map((e) => e.action)).toEqual([
        'checkpoint.created',
        'checkpoint.created',
        'checkpoint.updated',
        'checkpoint.deleted',
      ]);
    });
  });

  it('CHECK and unique rules: replay before timestamp, one per moment', async () => {
    await inRollback(async (tx) => {
      const { teacher, lesson, q1, q2 } = await setup(tx);
      const row = (timestampSeconds: number, replayFromSeconds: number, questionId: string) => ({
        videoId: lesson.id,
        timestampSeconds,
        replayFromSeconds,
        questionId,
        createdById: teacher.id,
      });
      await expectDbError(tx, () => tx.videoCheckpoint.create({ data: row(100, 100, q1.id) }));
      await expectDbError(tx, () => tx.videoCheckpoint.create({ data: row(100, -1, q1.id) }));
      await tx.videoCheckpoint.create({ data: row(100, 80, q1.id) });
      await expectDbError(tx, () => tx.videoCheckpoint.create({ data: row(100, 50, q2.id) }));
      expect(await tx.videoCheckpoint.count({ where: { videoId: lesson.id } })).toBe(1);
    });
  });

  it('checkpoint_guard: within the duration, same course, no retired question, drafts only', async () => {
    await inRollback(async (tx) => {
      const { banks, teacher, course, versionId, lesson, bank, q1, q2 } = await setup(tx);
      const other = await setup(tx);
      const add = (timestampSeconds: number, questionId: string) =>
        tx.videoCheckpoint.create({
          data: {
            videoId: lesson.id,
            timestampSeconds,
            replayFromSeconds: 0,
            questionId,
            createdById: teacher.id,
          },
        });
      await expectDbError(tx, () => add(301, q1.id));
      await expectDbError(tx, () => add(60, other.q1.id));
      await banks.retireQuestion(teacher, course.id, bank.id, q2.id, ctx);
      await expectDbError(tx, () => add(60, q2.id));
      const kept = await add(60, q1.id);
      // The lesson cannot be shortened below (or lose) its duration.
      await expectDbError(tx, () =>
        tx.video.update({ where: { id: lesson.id }, data: { durationSeconds: 59 } }),
      );

      await tx.courseVersion.update({
        where: { id: versionId },
        data: { status: 'PUBLISHED', publishedAt: new Date(), contentHash: 'f'.repeat(64) },
      });
      await expectDbError(tx, () =>
        tx.videoCheckpoint.update({ where: { id: kept.id }, data: { timestampSeconds: 70 } }),
      );
      await expectDbError(tx, () => tx.videoCheckpoint.delete({ where: { id: kept.id } }));
      await expectDbError(tx, () => add(90, q1.id));
    });
  });

  it('deleting a draft lesson deletes its checkpoints', async () => {
    await inRollback(async (tx) => {
      const { checkpoints, videos, teacher, lesson, q1 } = await setup(tx);
      await checkpoints.create(
        teacher,
        lesson.id,
        { timestampSeconds: 60, replayFromSeconds: 30, questionId: q1.id },
        ctx,
      );
      await videos.remove(teacher, lesson.id, ctx);
      expect(await tx.videoCheckpoint.count({ where: { videoId: lesson.id } })).toBe(0);
    });
  });
});
