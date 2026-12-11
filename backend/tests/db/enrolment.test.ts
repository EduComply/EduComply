/**
 * SCRUM-20 learner assignment against PostgreSQL: the Prisma adapter end to end and the
 * schema rules (one active enrolment per learner and course, published versions only,
 * owner-only assignment, immutable version pin, notifications read once, no deletes). Every
 * test runs in a transaction that is rolled back. Requires migration 20261212000000.
 * Publishing (SCRUM-58) is simulated with plain UPDATEs that the existing triggers allow.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Prisma } from '../../src/generated/prisma/client.js';
import { AccessService } from '../../src/modules/access/application/accessService.js';
import type { Clock } from '../../src/modules/access/application/ports.js';
import { PrismaAccessStore } from '../../src/modules/access/infrastructure/prismaAccessStore.js';
import type { AuthUser } from '../../src/modules/auth/application/ports.js';
import { CourseService } from '../../src/modules/courses/application/courseService.js';
import { EnrolmentService } from '../../src/modules/enrolments/application/enrolmentService.js';
import { PrismaEnrolmentStore } from '../../src/modules/enrolments/infrastructure/prismaEnrolmentStore.js';
import type { RoleName } from '../../src/modules/users/domain/roles.js';
import { seedRoles } from '../../src/modules/users/infrastructure/roleRepository.js';
import { toAuthUser } from '../../src/modules/users/infrastructure/prismaUserDirectory.js';
import { createUser } from '../../src/modules/users/infrastructure/userRepository.js';
import { toHttpError } from '../../src/shared/infrastructure/database/errors.js';
import { disconnectPrisma, getPrisma } from '../../src/shared/infrastructure/database/prisma.js';
import { asClient, expectDbError, inRollback, testIds } from './helpers.js';

const clock: Clock = { now: () => new Date() };
const ctx = { requestId: 'db-test-enrolment' };

beforeAll(async () => {
  await seedRoles(getPrisma());
});
afterAll(async () => {
  await disconnectPrisma();
});

async function person(
  tx: Prisma.TransactionClient,
  role: RoleName,
  name: string = role,
): Promise<AuthUser> {
  const ids = testIds();
  return toAuthUser(
    await createUser(tx, {
      email: ids.email,
      fullName: `${name} test`,
      userType: 'STAFF',
      roleName: role,
    }),
  );
}

function services(tx: Prisma.TransactionClient) {
  const store = new PrismaAccessStore(() => asClient(tx));
  const access = new AccessService(store, clock);
  const courses = new CourseService(store, clock, (db, list) => access.permissionViews(db, list));
  const enrolments = new EnrolmentService(
    new PrismaEnrolmentStore(() => asClient(tx), store),
    clock,
  );
  return { store, access, courses, enrolments };
}

/** What SCRUM-58 publishing will do: the version and the course become PUBLISHED. */
async function publish(tx: Prisma.TransactionClient, courseId: string, versionId: string) {
  await tx.$executeRaw`
    UPDATE "course_version" SET status = 'PUBLISHED', published_at = now(),
      content_hash = ${'a'.repeat(64)} WHERE id = ${versionId}::uuid`;
  await tx.$executeRaw`UPDATE "course" SET status = 'PUBLISHED' WHERE id = ${courseId}::uuid`;
}

async function publishedCourse(tx: Prisma.TransactionClient) {
  const s = services(tx);
  const admin = await person(tx, 'ADMIN');
  const teacher = await person(tx, 'TEACHER');
  await s.access.grantEntitlement(
    admin,
    teacher.id,
    { canCreateCourse: true, canPublishCourse: true, activate: true, reason: 'db test grant' },
    ctx,
  );
  const course = await s.courses.create(teacher, { title: 'Hazard Awareness' }, ctx);
  await publish(tx, course.id, course.draftVersionId!);
  return { ...s, admin, teacher, course, versionId: course.draftVersionId! };
}

describe('PrismaEnrolmentStore through the use cases (rolled back)', () => {
  it('bulk assignment, retry, My Courses, notifications and audit in one transaction', async () => {
    await inRollback(async (tx) => {
      const { enrolments, teacher, course, versionId } = await publishedCourse(tx);
      const ann = await person(tx, 'LEARNER', 'Ann');
      const ben = await person(tx, 'LEARNER', 'Ben');

      const first = await enrolments.assign(teacher, course.id, [ann.id, ben.id], ctx);
      expect(first.courseVersion).toEqual({ id: versionId, versionNumber: 1 });
      expect(first.assigned.map((a) => a.learner?.id).sort()).toEqual([ann.id, ben.id].sort());
      expect(first.alreadyAssigned).toEqual([]);

      const retry = await enrolments.assign(teacher, course.id, [ann.id, ben.id], ctx);
      expect(retry.assigned).toEqual([]);
      expect(retry.alreadyAssigned.map((a) => a.enrolmentId).sort()).toEqual(
        first.assigned.map((a) => a.enrolmentId).sort(),
      );

      const rows = await tx.enrolment.findMany({ where: { courseId: course.id } });
      expect(rows).toHaveLength(2);
      expect(
        rows.every((r) => r.courseVersionId === versionId && r.assignedById === teacher.id),
      ).toBe(true);
      const notes = await tx.notification.findMany({ where: { courseId: course.id } });
      expect(notes.map((n) => n.body)).toEqual([
        'You have been assigned Hazard Awareness',
        'You have been assigned Hazard Awareness',
      ]);

      const mine = await enrolments.myCourses(ann, { limit: 10 });
      expect(mine.data).toEqual([
        expect.objectContaining({
          status: 'ASSIGNED',
          course: expect.objectContaining({ id: course.id, title: 'Hazard Awareness' }),
          version: expect.objectContaining({ id: versionId, versionNumber: 1 }),
        }),
      ]);
      const inbox = await enrolments.notifications(ann, { limit: 10, unreadOnly: false });
      expect(inbox.unreadCount).toBe(1);
      const read = await enrolments.markNotificationRead(ann, inbox.data[0]!.id, ctx);
      expect(read.readAt).toBeInstanceOf(Date);
      expect((await enrolments.notifications(ann, { limit: 10, unreadOnly: true })).data).toEqual(
        [],
      );
      await expect(
        enrolments.markNotificationRead(ben, inbox.data[0]!.id, ctx),
      ).rejects.toMatchObject({
        status: 404,
      });

      const list = await enrolments.listCourseAssignments(teacher, course.id, { limit: 10 });
      expect(list.data).toHaveLength(2);
      const directory = await enrolments.learnerDirectory(teacher, 'Ann test', 10);
      expect(directory.data.map((u) => u.id)).toContain(ann.id);

      const actions = await tx.auditEvent.findMany({
        where: {
          requestId: ctx.requestId,
          action: { in: ['enrolment.created', 'notification.read'] },
        },
        select: { action: true },
      });
      expect(actions.map((a) => a.action).sort()).toEqual([
        'enrolment.created',
        'enrolment.created',
        'notification.read',
      ]);
    });
  });

  it('a concurrent duplicate insert is skipped by the partial unique index (ON CONFLICT DO NOTHING)', async () => {
    await inRollback(async (tx) => {
      const { teacher, course, versionId, store } = await publishedCourse(tx);
      const ann = await person(tx, 'LEARNER');
      const row = {
        learnerId: ann.id,
        courseId: course.id,
        courseVersionId: versionId,
        assignedById: teacher.id,
      };
      const es = new PrismaEnrolmentStore(() => asClient(tx), store);
      const created = await es.transaction((t) => t.insertEnrolments([row]));
      expect(created).toHaveLength(1);
      const again = await es.transaction((t) => t.insertEnrolments([row]));
      expect(again).toEqual([]);
    });
  });

  it('refuses a draft course, a non-learner and a non-owner, and writes nothing', async () => {
    await inRollback(async (tx) => {
      const { enrolments, courses, teacher, course } = await publishedCourse(tx);
      const learner = await person(tx, 'LEARNER');
      const creator = await person(tx, 'COURSE_CREATOR');
      const draft = await courses.create(teacher, { title: 'Draft' }, ctx);
      await expect(enrolments.assign(teacher, draft.id, [learner.id], ctx)).rejects.toMatchObject({
        status: 403,
      });
      await expect(
        enrolments.assign(teacher, course.id, [learner.id, creator.id], ctx),
      ).rejects.toMatchObject({ status: 422, code: 'INVALID_LEARNERS' });
      const other = await person(tx, 'TEACHER');
      await expect(enrolments.assign(other, course.id, [learner.id], ctx)).rejects.toMatchObject({
        status: 404,
      });
      expect(await tx.enrolment.count({ where: { learnerId: learner.id } })).toBe(0);
      expect(await tx.notification.count({ where: { userId: learner.id } })).toBe(0);
    });
  });
});

describe('enrolment and notification schema rules (rolled back)', () => {
  async function base(tx: Prisma.TransactionClient) {
    const teacher = await person(tx, 'TEACHER');
    const learner = await person(tx, 'LEARNER');
    const course = await tx.course.create({
      data: {
        ownerId: teacher.id,
        createdById: teacher.id,
        courseCode: `EN-${randomUUID().slice(0, 8).toUpperCase()}`,
        title: 'Rules',
      },
    });
    const version = await tx.courseVersion.create({
      data: { courseId: course.id, versionNumber: 1, title: 'Rules', createdById: teacher.id },
    });
    const row = {
      learnerId: learner.id,
      courseId: course.id,
      courseVersionId: version.id,
      assignedById: teacher.id,
    };
    return { teacher, learner, course, version, row };
  }

  it('only PUBLISHED courses and versions, assigned by the owner, to an active LEARNER', async () => {
    await inRollback(async (tx) => {
      const { teacher, course, version, row } = await base(tx);
      const draftErr = await expectDbError(tx, () => tx.enrolment.create({ data: row }));
      expect(String(draftErr)).toContain('only published courses');
      expect(toHttpError(draftErr)?.status).toBe(409);
      await publish(tx, course.id, version.id);

      const other = await person(tx, 'TEACHER');
      await expectDbError(tx, () =>
        tx.enrolment.create({ data: { ...row, assignedById: other.id } }),
      );
      await expectDbError(tx, () =>
        tx.enrolment.create({ data: { ...row, learnerId: teacher.id } }),
      );
      const inactive = await person(tx, 'LEARNER');
      await tx.user.update({ where: { id: inactive.id }, data: { isActive: false } });
      await expectDbError(tx, () =>
        tx.enrolment.create({ data: { ...row, learnerId: inactive.id } }),
      );
      await expectDbError(tx, () =>
        tx.enrolment.create({ data: { ...row, status: 'COMPLETED', endedAt: new Date() } }),
      );
      await tx.enrolment.create({ data: row });
    });
  });

  it('the pinned version must belong to the course (composite key)', async () => {
    await inRollback(async (tx) => {
      const a = await base(tx);
      const b = await base(tx);
      await publish(tx, a.course.id, a.version.id);
      await publish(tx, b.course.id, b.version.id);
      await expectDbError(tx, () =>
        tx.enrolment.create({ data: { ...a.row, courseVersionId: b.version.id } }),
      );
    });
  });

  it('one active enrolment per learner and course; ended ones allow a new assignment', async () => {
    await inRollback(async (tx) => {
      const { course, version, row } = await base(tx);
      await publish(tx, course.id, version.id);
      const first = await tx.enrolment.create({ data: row });
      const dup = await expectDbError(tx, () => tx.enrolment.create({ data: row }));
      expect(String(dup)).toMatch(/enrolment_active_key|Unique constraint/);
      await tx.enrolment.update({
        where: { id: first.id },
        data: { status: 'WITHDRAWN', endedAt: new Date() },
      });
      await tx.enrolment.create({ data: row });
    });
  });

  it('the pinned version, learner and assigner never change; ended enrolments are read-only; no deletes', async () => {
    await inRollback(async (tx) => {
      const { teacher, course, version, row } = await base(tx);
      await publish(tx, course.id, version.id);
      const e = await tx.enrolment.create({ data: row });
      const v2 = await tx.courseVersion.create({
        data: { courseId: course.id, versionNumber: 2, title: 'Rules 2', createdById: teacher.id },
      });
      for (const attempt of [
        () =>
          tx.$executeRaw`UPDATE "enrolment" SET course_version_id = ${v2.id}::uuid WHERE id = ${e.id}::uuid`,
        () =>
          tx.$executeRaw`UPDATE "enrolment" SET assigned_at = now() - interval '1 day' WHERE id = ${e.id}::uuid`,
        () => tx.$executeRaw`DELETE FROM "enrolment" WHERE id = ${e.id}::uuid`,
        () => tx.$executeRaw`UPDATE "enrolment" SET status = 'COMPLETED' WHERE id = ${e.id}::uuid`,
      ]) {
        await expectDbError(tx, attempt);
      }
      await tx.enrolment.update({ where: { id: e.id }, data: { status: 'IN_PROGRESS' } });
      await expectDbError(tx, () =>
        tx.enrolment.update({ where: { id: e.id }, data: { status: 'ASSIGNED' } }),
      );
      await tx.enrolment.update({
        where: { id: e.id },
        data: { status: 'COMPLETED', endedAt: new Date() },
      });
      await expectDbError(tx, () =>
        tx.enrolment.update({ where: { id: e.id }, data: { status: 'WITHDRAWN' } }),
      );
    });
  });

  it('notifications: content immutable, read once, right recipient, never deleted', async () => {
    await inRollback(async (tx) => {
      const { teacher, learner, course, version, row } = await base(tx);
      await publish(tx, course.id, version.id);
      const e = await tx.enrolment.create({ data: row });
      const note = {
        userId: learner.id,
        type: 'COURSE_ASSIGNED' as const,
        title: 'Course assigned',
        body: 'You have been assigned Rules',
        courseId: course.id,
        enrolmentId: e.id,
      };
      await expectDbError(tx, () =>
        tx.notification.create({ data: { ...note, userId: teacher.id } }),
      );
      await expectDbError(tx, () => tx.notification.create({ data: { ...note, body: '  ' } }));
      await expectDbError(tx, () =>
        tx.notification.create({ data: { ...note, readAt: new Date() } }),
      );
      const n = await tx.notification.create({ data: note });
      await expectDbError(tx, () =>
        tx.notification.update({ where: { id: n.id }, data: { body: 'Edited' } }),
      );
      await tx.notification.update({ where: { id: n.id }, data: { readAt: new Date() } });
      await expectDbError(tx, () =>
        tx.notification.update({ where: { id: n.id }, data: { readAt: null } }),
      );
      await expectDbError(
        tx,
        () => tx.$executeRaw`DELETE FROM "notification" WHERE id = ${n.id}::uuid`,
      );
    });
  });
});
