/**
 * Learner assignment and notifications (SCRUM-20).
 *
 * The course owner (policy 'learner.assign': owner with a course-creation entitlement, course
 * PUBLISHED) assigns one or many learners. Each enrolment pins the course's EXACT published
 * version, chosen by the server; it is never replaced when a newer version is published. The
 * learner sees the course in "My Courses" at once (no acceptance step) and gets the
 * notification "You have been assigned <course>".
 *
 * Bulk semantics: the whole request is validated first and is all-or-nothing — one invalid
 * learner refuses everything (422) and nothing, not even a notification, is written. Learners
 * who already have an active enrolment in the course are skipped and reported in
 * `alreadyAssigned` (a safe retry), and get no second notification.
 *
 * Concurrency: the transaction locks the course, the actor's, the owner's and every learner's
 * user row (FOR SHARE, id order — the F-01 pattern), so a concurrent role change either
 * commits first and is seen, or waits. The published version is read FOR SHARE. A concurrent
 * duplicate assignment hits the partial unique index and is skipped (ON CONFLICT DO NOTHING).
 */
import {
  AccessAudit,
  loadActor,
  summary,
  type UserSummary,
} from '../../access/application/accessService.js';
import { AccessError, enforce, notFound } from '../../access/application/errors.js';
import type { Clock, UserBrief } from '../../access/application/ports.js';
import {
  authorizeCourse,
  authorizeSystem,
  type CourseResource,
} from '../../access/domain/policies.js';
import { AuditAction } from '../../audit/domain/auditActions.js';
import type { AuthUser, RequestContext } from '../../auth/application/ports.js';
import type {
  EnrolmentRecord,
  EnrolmentStatus,
  EnrolmentStore,
  NotificationRecord,
  Page,
} from './ports.js';

/** At most this many learners per assignment request. */
export const MAX_LEARNERS_PER_ASSIGNMENT = 100;

/** The notification text required by the client ("You have been assigned <course>"). */
export const assignedNotification = (courseTitle: string) => ({
  title: 'Course assigned',
  body: `You have been assigned ${courseTitle}`,
});

export interface AssignmentResult {
  courseId: string;
  courseVersion: { id: string; versionNumber: number };
  assigned: Array<{
    enrolmentId: string;
    learner: UserSummary | null;
    assignedAt: Date;
    notificationId: string;
  }>;
  /** Learners who already had an active enrolment: skipped, no new notification. */
  alreadyAssigned: Array<{ enrolmentId: string | null; learner: UserSummary | null }>;
}

export interface CourseAssignmentView {
  enrolmentId: string;
  learner: UserSummary | null;
  status: EnrolmentStatus;
  assignedAt: Date;
  assignedBy: UserSummary | null;
  courseVersion: { id: string; versionNumber: number | null };
  endedAt: Date | null;
}

export interface MyCourseView {
  enrolmentId: string;
  status: EnrolmentStatus;
  assignedAt: Date;
  assignedBy: UserSummary | null;
  /** Title and description of the exact version the learner was assigned. */
  course: { id: string; courseCode: string; title: string; description: string | null };
  version: { id: string; versionNumber: number; publishedAt: Date | null };
}

export interface NotificationView {
  id: string;
  type: NotificationRecord['type'];
  title: string;
  body: string;
  courseId: string | null;
  createdAt: Date;
  readAt: Date | null;
}

const ctxAudit = (ctx: RequestContext) => ({ requestId: ctx.requestId, ip: ctx.ip });

const toNotificationView = (n: NotificationRecord): NotificationView => ({
  id: n.id,
  type: n.type,
  title: n.title,
  body: n.body,
  courseId: n.courseId,
  createdAt: n.createdAt,
  readAt: n.readAt,
});

function paged<T extends { id: string }, V>(rows: T[], limit: number, map: (rows: T[]) => V[]) {
  const page = rows.slice(0, limit);
  return {
    data: map(page),
    page: { nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null, limit },
  };
}

export class EnrolmentService {
  private readonly store: EnrolmentStore;
  private readonly clock: Clock;

  constructor(store: EnrolmentStore, clock: Clock) {
    this.store = store;
    this.clock = clock;
  }

  /** Assigns the course's published version to one or many learners (see module comment). */
  async assign(
    user: AuthUser,
    courseId: string,
    learnerIds: readonly string[],
    ctx: RequestContext,
  ): Promise<AssignmentResult> {
    const ids = [...new Set(learnerIds)];
    return this.store.transaction(async (tx) => {
      const course = await tx.lockCourse(courseId);
      if (!course) throw notFound();
      const locked = new Map(
        (await tx.lockUsersForShare([user.id, course.ownerId, ...ids])).map((u) => [u.id, u]),
      );
      const me = locked.get(user.id);
      const current: AuthUser = me
        ? { ...user, role: me.role, isActive: me.isActive }
        : { ...user, isActive: false };
      const actor = await loadActor(tx, current, this.clock);
      const resource: CourseResource = {
        course: {
          id: course.id,
          ownerId: course.ownerId,
          ownerRole: locked.get(course.ownerId)?.role ?? null,
          status: course.status,
        },
        delegation: await tx.getActivePermission(course.id, user.id),
      };
      const decision = authorizeCourse(actor, 'learner.assign', resource);
      if (!decision.allowed) {
        await this.store.auditBestEffort({
          action: AccessAudit.AccessDenied,
          actorId: user.id,
          targetType: 'course',
          targetId: courseId,
          metadata: {
            attempted: 'learner.assign',
            status: decision.status,
            reason: decision.reason,
            role: current.role,
          },
          ...ctxAudit(ctx),
        });
      }
      enforce(decision);

      const version = await tx.lockPublishedVersion(course.id);
      if (!version) {
        throw new AccessError(
          409,
          'NO_PUBLISHED_VERSION',
          'The course has no published version to assign.',
        );
      }
      const invalid = ids.filter((id) => {
        const u = locked.get(id);
        return !u || u.role !== 'LEARNER' || !u.isActive;
      });
      if (invalid.length) {
        throw new AccessError(
          422,
          'INVALID_LEARNERS',
          `Only active learner accounts can be assigned. Not assignable: ${invalid.join(', ')}.`,
        );
      }

      const existing = new Map(
        (await tx.listActiveEnrolments(course.id, ids)).map((e) => [e.learnerId, e]),
      );
      const created = await tx.insertEnrolments(
        ids
          .filter((id) => !existing.has(id))
          .map((learnerId) => ({
            learnerId,
            courseId: course.id,
            courseVersionId: version.id,
            assignedById: user.id,
          })),
      );
      const text = assignedNotification(course.title);
      const notifications = await tx.insertNotifications(
        created.map((e) => ({
          userId: e.learnerId,
          type: 'COURSE_ASSIGNED' as const,
          ...text,
          courseId: course.id,
          enrolmentId: e.id,
        })),
      );
      const noteFor = new Map(notifications.map((n) => [n.enrolmentId, n]));
      for (const e of created) {
        await tx.audit({
          action: AuditAction.EnrolmentCreated,
          actorId: user.id,
          targetType: 'enrolment',
          targetId: e.id,
          metadata: {
            courseId: course.id,
            courseVersionId: version.id,
            versionNumber: version.versionNumber,
            learnerId: e.learnerId,
            notificationId: noteFor.get(e.id)?.id ?? null,
          },
          ...ctxAudit(ctx),
        });
      }

      // A concurrent request may have assigned some of them in between: report, don't fail.
      const createdFor = new Set(created.map((e) => e.learnerId));
      const skipped = ids.filter((id) => !createdFor.has(id));
      const skippedRows =
        skipped.length > existing.size ? await tx.listActiveEnrolments(course.id, skipped) : [];
      const enrolmentOf = (id: string) =>
        existing.get(id)?.id ?? skippedRows.find((e) => e.learnerId === id)?.id ?? null;
      const person = (id: string) => summary(locked.get(id));
      return {
        courseId: course.id,
        courseVersion: { id: version.id, versionNumber: version.versionNumber },
        assigned: created.map((e) => ({
          enrolmentId: e.id,
          learner: person(e.learnerId),
          assignedAt: e.assignedAt,
          notificationId: noteFor.get(e.id)!.id,
        })),
        alreadyAssigned: skipped.map((id) => ({
          enrolmentId: enrolmentOf(id),
          learner: person(id),
        })),
      };
    });
  }

  /** The owner's view of who is assigned (policy 'learner.progress.view'). */
  async listCourseAssignments(user: AuthUser, courseId: string, page: Page) {
    const db = this.store.read;
    const course = await db.getCourse(courseId);
    if (!course) throw notFound();
    const actor = await loadActor(db, user, this.clock);
    const owner = await db.getUser(course.ownerId);
    enforce(
      authorizeCourse(actor, 'learner.progress.view', {
        course: {
          id: course.id,
          ownerId: course.ownerId,
          ownerRole: owner?.role ?? null,
          status: course.status,
        },
        delegation: await db.getActivePermission(course.id, user.id),
      }),
    );
    const rows = await db.listCourseEnrolments(course.id, { ...page, limit: page.limit + 1 });
    const visible = rows.slice(0, page.limit);
    const [people, versions] = await Promise.all([
      db.getUsers([...new Set(visible.flatMap((e) => [e.learnerId, e.assignedById]))]),
      db.listVersions(course.id),
    ]);
    const byId = new Map(people.map((u) => [u.id, u]));
    const versionNumber = new Map(versions.map((v) => [v.id, v.versionNumber]));
    return paged(rows, page.limit, (list: EnrolmentRecord[]) =>
      list.map((e): CourseAssignmentView => ({
        enrolmentId: e.id,
        learner: summary(byId.get(e.learnerId)),
        status: e.status,
        assignedAt: e.assignedAt,
        assignedBy: summary(byId.get(e.assignedById)),
        courseVersion: {
          id: e.courseVersionId,
          versionNumber: versionNumber.get(e.courseVersionId) ?? null,
        },
        endedAt: e.endedAt,
      })),
    );
  }

  /** "My Courses": only the signed-in learner's own assigned courses. */
  async myCourses(user: AuthUser, page: Page) {
    const db = this.store.read;
    enforce(authorizeSystem(await loadActor(db, user, this.clock), 'enrolment.list_own'));
    const rows = await db.listMyCourses(user.id, { ...page, limit: page.limit + 1 });
    const assigners = await db.getUsers([
      ...new Set(rows.slice(0, page.limit).map((r) => r.enrolment.assignedById)),
    ]);
    const byId = new Map(assigners.map((u) => [u.id, u]));
    const withId = rows.map((r) => ({ ...r, id: r.enrolment.id }));
    return paged(withId, page.limit, (list) =>
      list.map((r): MyCourseView => ({
        enrolmentId: r.enrolment.id,
        status: r.enrolment.status,
        assignedAt: r.enrolment.assignedAt,
        assignedBy: summary(byId.get(r.enrolment.assignedById)),
        course: {
          id: r.course.id,
          courseCode: r.course.courseCode,
          title: r.version.title,
          description: r.version.description,
        },
        version: {
          id: r.version.id,
          versionNumber: r.version.versionNumber,
          publishedAt: r.version.publishedAt,
        },
      })),
    );
  }

  /** Learners a course owner can pick when assigning (policy 'learner.directory'). */
  async learnerDirectory(user: AuthUser, q: string | undefined, limit: number) {
    const db = this.store.read;
    enforce(authorizeSystem(await loadActor(db, user, this.clock), 'learner.directory'));
    const rows: UserBrief[] = await db.searchLearners(q, limit);
    return { data: rows.map((u) => summary(u)!) };
  }

  /** The signed-in user's own notifications, newest first, with the unread count. */
  async notifications(user: AuthUser, query: Page & { unreadOnly: boolean }) {
    const db = this.store.read;
    enforce(authorizeSystem(await loadActor(db, user, this.clock), 'notification.list_own'));
    const [rows, unreadCount] = await Promise.all([
      db.listNotifications(user.id, { ...query, limit: query.limit + 1 }),
      db.countUnreadNotifications(user.id),
    ]);
    return { ...paged(rows, query.limit, (list) => list.map(toNotificationView)), unreadCount };
  }

  /** Marks one of the caller's notifications read (idempotent; another user's id → 404). */
  async markNotificationRead(
    user: AuthUser,
    notificationId: string,
    ctx: RequestContext,
  ): Promise<NotificationView> {
    enforce(
      authorizeSystem(await loadActor(this.store.read, user, this.clock), 'notification.list_own'),
    );
    return this.store.transaction(async (tx) => {
      const current = await tx.lockNotification(user.id, notificationId);
      if (!current) throw notFound();
      if (current.readAt) return toNotificationView(current);
      const read = await tx.markNotificationRead(current.id, this.clock.now());
      await tx.audit({
        action: AuditAction.NotificationRead,
        actorId: user.id,
        targetType: 'notification',
        targetId: current.id,
        metadata: { type: current.type },
        ...ctxAudit(ctx),
      });
      return toNotificationView(read);
    });
  }
}
