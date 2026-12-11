import type {
  AccessTx,
  AuditInput,
  UserBrief,
} from '../../src/modules/access/application/ports.js';
import type {
  EnrolmentRecord,
  EnrolmentStore,
  EnrolmentTx,
  NotificationRecord,
} from '../../src/modules/enrolments/application/ports.js';
import { ConstraintViolation, type MemoryAccess } from './memoryAccess.js';

interface EnrolmentState {
  enrolments: EnrolmentRecord[];
  notifications: NotificationRecord[];
}

let seq = 0;
const nextId = () => {
  seq += 1;
  // Time-ordered like UUID v7, so "newest first" sorting by id works.
  return `${String(seq).padStart(8, '0')}-e2a1-7000-8000-${String(seq).padStart(12, '0')}`;
};

/**
 * MOCK EnrolmentStore over MemoryAccess with the invariants of the PostgreSQL schema
 * (enrolment_guard, enrolment_active_key, notification_guard). A failed transaction restores
 * both stores. `beforeInsert` lets a test simulate a concurrent duplicate.
 */
export class MemoryEnrolments implements EnrolmentStore {
  state: EnrolmentState = { enrolments: [], notifications: [] };
  readonly access: MemoryAccess;
  /** Test hook: runs inside insertEnrolments before the rows are checked. */
  beforeInsert: (() => void) | null = null;

  constructor(access: MemoryAccess) {
    this.access = access;
  }

  private wrap(atx: AccessTx): EnrolmentTx {
    const s = () => this.state;
    const access = this.access;
    const hook = () => {
      const h = this.beforeInsert;
      this.beforeInsert = null;
      h?.();
    };
    const active = (learnerId: string, courseId: string) =>
      s().enrolments.find(
        (e) => e.learnerId === learnerId && e.courseId === courseId && e.endedAt === null,
      );
    return {
      ...atx,
      async listActiveEnrolments(courseId, learnerIds) {
        return structuredClone(
          s().enrolments.filter(
            (e) => e.courseId === courseId && learnerIds.includes(e.learnerId) && !e.endedAt,
          ),
        );
      },
      async listCourseEnrolments(courseId, page) {
        return structuredClone(
          s()
            .enrolments.filter((e) => e.courseId === courseId)
            .sort((a, b) => b.id.localeCompare(a.id))
            .filter((e) => !page.cursor || e.id < page.cursor)
            .slice(0, page.limit),
        );
      },
      async listMyCourses(learnerId, page) {
        return s()
          .enrolments.filter((e) => e.learnerId === learnerId && e.status !== 'WITHDRAWN')
          .sort((a, b) => b.id.localeCompare(a.id))
          .filter((e) => !page.cursor || e.id < page.cursor)
          .slice(0, page.limit)
          .map((e) => {
            const course = access.state.courses.find((c) => c.id === e.courseId)!;
            const v = access.state.versions.find((x) => x.id === e.courseVersionId)!;
            return structuredClone({
              enrolment: e,
              course: { id: course.id, courseCode: course.courseCode },
              version: {
                id: v.id,
                versionNumber: v.versionNumber,
                title: v.title,
                description: v.description,
                publishedAt: v.publishedAt,
              },
            });
          });
      },
      async listNotifications(userId, q) {
        return structuredClone(
          s()
            .notifications.filter((n) => n.userId === userId && (!q.unreadOnly || !n.readAt))
            .sort((a, b) => b.id.localeCompare(a.id))
            .filter((n) => !q.cursor || n.id < q.cursor)
            .slice(0, q.limit),
        );
      },
      async countUnreadNotifications(userId) {
        return s().notifications.filter((n) => n.userId === userId && !n.readAt).length;
      },
      async searchLearners(q, limit) {
        return [...access.users.values()]
          .filter((u) => u.role === 'LEARNER' && u.isActive)
          .filter(
            (u) =>
              !q ||
              u.email.toLowerCase().includes(q.toLowerCase()) ||
              u.fullName.toLowerCase().includes(q.toLowerCase()),
          )
          .sort((a, b) => a.fullName.localeCompare(b.fullName))
          .slice(0, limit)
          .map((u): UserBrief => ({
            id: u.id,
            email: u.email,
            fullName: u.fullName,
            role: u.role,
            isActive: u.isActive,
          }));
      },
      async lockPublishedVersion(courseId) {
        const v = access.state.versions
          .filter((x) => x.courseId === courseId && x.status === 'PUBLISHED')
          .sort((a, b) => b.versionNumber - a.versionNumber)[0];
        return v ? structuredClone(v) : null;
      },
      async lockNotification(userId, id) {
        const n = s().notifications.find((x) => x.id === id && x.userId === userId);
        return n ? structuredClone(n) : null;
      },
      async insertEnrolments(rows) {
        hook();
        const out: EnrolmentRecord[] = [];
        for (const r of rows) {
          const learner = access.users.get(r.learnerId);
          if (learner?.role !== 'LEARNER' || !learner.isActive) {
            throw new ConstraintViolation('enrolment_guard learner');
          }
          const course = access.state.courses.find((c) => c.id === r.courseId);
          const version = access.state.versions.find(
            (v) => v.id === r.courseVersionId && v.courseId === r.courseId,
          );
          if (course?.status !== 'PUBLISHED' || version?.status !== 'PUBLISHED') {
            throw new ConstraintViolation('enrolment_guard published');
          }
          if (course.ownerId !== r.assignedById) {
            throw new ConstraintViolation('enrolment_guard owner');
          }
          if (active(r.learnerId, r.courseId)) continue; // ON CONFLICT DO NOTHING
          const now = new Date();
          const row: EnrolmentRecord = {
            id: nextId(),
            ...r,
            assignedAt: now,
            status: 'ASSIGNED',
            endedAt: null,
            createdAt: now,
            updatedAt: now,
          };
          s().enrolments.push(row);
          out.push(structuredClone(row));
        }
        return out;
      },
      async insertNotifications(rows) {
        return rows.map((r) => {
          const e = r.enrolmentId ? s().enrolments.find((x) => x.id === r.enrolmentId) : null;
          if (r.enrolmentId && e?.learnerId !== r.userId) {
            throw new ConstraintViolation('notification_guard recipient');
          }
          const row: NotificationRecord = {
            id: nextId(),
            ...r,
            createdAt: new Date(),
            readAt: null,
          };
          s().notifications.push(row);
          return structuredClone(row);
        });
      },
      async markNotificationRead(id, readAt) {
        const n = s().notifications.find((x) => x.id === id);
        if (!n || n.readAt) throw new ConstraintViolation('notification_guard read once');
        n.readAt = readAt;
        return structuredClone(n);
      },
    };
  }

  get read(): EnrolmentTx {
    return this.wrap(this.access.read);
  }

  async transaction<T>(fn: (tx: EnrolmentTx) => Promise<T>): Promise<T> {
    const snapshot = structuredClone(this.state);
    try {
      return await this.access.transaction((atx) => fn(this.wrap(atx)));
    } catch (err) {
      this.state = snapshot;
      throw err;
    }
  }

  auditBestEffort(event: AuditInput): Promise<void> {
    return this.access.auditBestEffort(event);
  }
}
