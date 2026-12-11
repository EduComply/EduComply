import { randomUUID } from 'node:crypto';
import type {
  AccessStore,
  AccessTx,
  AssessmentConfigRecord,
  AuditInput,
  CourseChange,
  CourseRecord,
  EntitlementQuery,
  EntitlementStatusChange,
  ModuleRecord,
  NewEntitlement,
  NewPermission,
  PermissionRecord,
  NewSegment,
  NewVideo,
  SegmentChange,
  SegmentRecord,
  UserBrief,
  VersionRecord,
  VersionStatusChange,
  VideoChange,
  VideoRecord,
} from '../../src/modules/access/application/ports.js';
import type { EntitlementRecord } from '../../src/modules/access/domain/entitlements.js';
import type { AuthUser } from '../../src/modules/auth/application/ports.js';

interface State {
  courses: CourseRecord[];
  versions: VersionRecord[];
  modules: ModuleRecord[];
  videos: VideoRecord[];
  segments: SegmentRecord[];
  permissions: PermissionRecord[];
  entitlements: EntitlementRecord[];
  assessments: AssessmentConfigRecord[];
  audit: AuditInput[];
}

const clone = (s: State): State => structuredClone(s);

/** Error shaped like a PostgreSQL constraint violation raised by the real schema. */
export class ConstraintViolation extends Error {
  readonly constraint: string;
  constructor(constraint: string) {
    super(`constraint violated: ${constraint}`);
    this.constraint = constraint;
  }
}

/**
 * MOCK AccessStore with the same invariants as the PostgreSQL schema (partial unique indexes,
 * immutability and role triggers, composite scope keys). A transaction works on the shared
 * state and is rolled back by restoring a snapshot when the callback throws, so tests can
 * check that failed operations leave no partial change. The real adapter is covered by
 * tests/db and the SQL suite.
 */
export class MemoryAccess implements AccessStore {
  state: State = {
    courses: [],
    versions: [],
    modules: [],
    videos: [],
    segments: [],
    permissions: [],
    entitlements: [],
    assessments: [],
    audit: [],
  };
  /** Set to make the next transaction fail after its writes (rollback test). */
  failNextCommit = false;
  readonly users: Map<string, AuthUser>;
  private seq = 0;

  constructor(users: Map<string, AuthUser>) {
    this.users = users;
  }

  private brief(u: AuthUser | undefined): UserBrief | null {
    return u
      ? { id: u.id, email: u.email, fullName: u.fullName, role: u.role, isActive: u.isActive }
      : null;
  }

  private nextId(): string {
    // Time-ordered like UUID v7, so "newest first" sorting by id works.
    this.seq += 1;
    return `${String(this.seq).padStart(8, '0')}-${randomUUID().slice(9)}`;
  }

  private tx(): AccessTx {
    const s = () => this.state;
    // Named accessors instead of aliasing `this` (the object-literal methods below rebind it).
    const self = {
      brief: (u: AuthUser | undefined) => this.brief(u),
      users: this.users,
      nextId: () => this.nextId(),
    };
    const perm = (id: string) => s().permissions.find((p) => p.id === id) ?? null;
    /** Same rules as the video_segment CHECKs, exclusion constraint and segment_guard. */
    const checkSegment = (g: SegmentRecord, selfId: string | null) => {
      if (g.startSeconds < 0 || g.endSeconds <= g.startSeconds) {
        throw new ConstraintViolation('video_segment_range_chk');
      }
      if (g.warningText.trim() === '') {
        throw new ConstraintViolation('video_segment_warning_not_blank_chk');
      }
      if ((g.status === 'APPROVED') !== (g.approvedById !== null && g.approvedAt !== null)) {
        throw new ConstraintViolation('video_segment_approval_chk');
      }
      const video = s().videos.find((v) => v.id === g.videoId);
      const version = s().versions.find((v) => v.id === video?.courseVersionId);
      if (version?.status !== 'DRAFT') throw new ConstraintViolation('segment_guard');
      if (video?.durationSeconds == null || g.endSeconds > video.durationSeconds) {
        throw new ConstraintViolation('segment_guard');
      }
      if (
        s().segments.some(
          (o) =>
            o.id !== selfId &&
            o.videoId === g.videoId &&
            o.startSeconds < g.endSeconds &&
            g.startSeconds < o.endSeconds,
        )
      ) {
        throw new ConstraintViolation('video_segment_no_overlap_excl');
      }
    };
    const reader: AccessTx = {
      async getUser(id) {
        return self.brief(self.users.get(id));
      },
      async getUsers(ids) {
        return ids.map((id) => self.brief(self.users.get(id))).filter((u): u is UserBrief => !!u);
      },
      async searchCourseCreators(q, limit) {
        return [...self.users.values()]
          .filter((u) => u.role === 'COURSE_CREATOR' && u.isActive)
          .filter(
            (u) =>
              !q ||
              u.email.toLowerCase().includes(q.toLowerCase()) ||
              u.fullName.toLowerCase().includes(q.toLowerCase()),
          )
          .slice(0, limit)
          .map((u) => self.brief(u)!);
      },
      async listEntitlements(userId) {
        return s()
          .entitlements.filter((e) => e.userId === userId)
          .sort((a, b) => b.id.localeCompare(a.id));
      },
      async getEntitlement(id) {
        return s().entitlements.find((e) => e.id === id) ?? null;
      },
      async searchEntitlements(q: EntitlementQuery) {
        return s()
          .entitlements.filter(
            (e) => (!q.status || e.status === q.status) && (!q.userId || e.userId === q.userId),
          )
          .sort((a, b) => b.id.localeCompare(a.id))
          .filter((e) => !q.cursor || e.id < q.cursor)
          .slice(0, q.limit);
      },
      async getCourse(id) {
        return s().courses.find((c) => c.id === id) ?? null;
      },
      async getCourses(ids) {
        return s().courses.filter((c) => ids.includes(c.id));
      },
      async listOwnedCourses(ownerId, limit, cursor) {
        return s()
          .courses.filter((c) => c.ownerId === ownerId)
          .sort((a, b) => b.id.localeCompare(a.id))
          .filter((c) => !cursor || c.id < cursor)
          .slice(0, limit);
      },
      async countOwnedCourses(ownerId) {
        return s().courses.filter((c) => c.ownerId === ownerId).length;
      },
      async courseCodeExists(code) {
        return s().courses.some((c) => c.courseCode === code);
      },
      async listVersions(courseId) {
        return s()
          .versions.filter((v) => v.courseId === courseId)
          .sort((a, b) => a.versionNumber - b.versionNumber);
      },
      async listVersionsForCourses(courseIds) {
        const wanted = new Set(courseIds);
        return s()
          .versions.filter((v) => wanted.has(v.courseId))
          .sort((a, b) => a.versionNumber - b.versionNumber);
      },
      async getVersion(courseId, versionId) {
        return s().versions.find((v) => v.id === versionId && v.courseId === courseId) ?? null;
      },
      async getVersionById(versionId) {
        return s().versions.find((v) => v.id === versionId) ?? null;
      },
      async listModules(versionId) {
        return s()
          .modules.filter((m) => m.courseVersionId === versionId)
          .sort((a, b) => a.sequenceOrder - b.sequenceOrder);
      },
      async listVideos(moduleIds) {
        return s()
          .videos.filter((v) => moduleIds.includes(v.moduleId))
          .sort(
            (a, b) => a.moduleId.localeCompare(b.moduleId) || a.sequenceOrder - b.sequenceOrder,
          );
      },
      async getVideo(id) {
        return s().videos.find((v) => v.id === id) ?? null;
      },
      async listSegments(videoIds) {
        return s()
          .segments.filter((g) => videoIds.includes(g.videoId))
          .sort((a, b) => a.videoId.localeCompare(b.videoId) || a.startSeconds - b.startSeconds);
      },
      async getSegment(id) {
        return s().segments.find((g) => g.id === id) ?? null;
      },
      async findModulesInCourse(courseId, ids) {
        const versions = new Set(
          s()
            .versions.filter((v) => v.courseId === courseId)
            .map((v) => v.id),
        );
        return s().modules.filter((m) => ids.includes(m.id) && versions.has(m.courseVersionId));
      },
      async getModules(ids) {
        return s().modules.filter((m) => ids.includes(m.id));
      },
      async getPermission(id) {
        return perm(id);
      },
      async getActivePermission(courseId, creatorId) {
        return (
          s().permissions.find(
            (p) => p.courseId === courseId && p.creatorId === creatorId && p.revokedAt === null,
          ) ?? null
        );
      },
      async listPermissionsForCourse(courseId, includeRevoked) {
        return s()
          .permissions.filter((p) => p.courseId === courseId && (includeRevoked || !p.revokedAt))
          .sort((a, b) => b.id.localeCompare(a.id));
      },
      async listActivePermissionsForCreator(creatorId) {
        return s().permissions.filter((p) => p.creatorId === creatorId && !p.revokedAt);
      },
      async listActivePermissionsOnOwnedCourses(ownerId) {
        const owned = new Set(
          s()
            .courses.filter((c) => c.ownerId === ownerId)
            .map((c) => c.id),
        );
        return s().permissions.filter((p) => owned.has(p.courseId) && !p.revokedAt);
      },

      // ── writes / locks ──
      async lockUser(id) {
        return self.brief(self.users.get(id));
      },
      async lockUsersForShare(ids) {
        return [...new Set(ids)]
          .map((id) => self.brief(self.users.get(id)))
          .filter((u): u is UserBrief => !!u);
      },
      async lockEntitlement(id) {
        return s().entitlements.find((e) => e.id === id) ?? null;
      },
      async lockCourse(id) {
        return s().courses.find((c) => c.id === id) ?? null;
      },
      async lockCourseForUpdate(id) {
        return s().courses.find((c) => c.id === id) ?? null;
      },
      async updateCourse(id, change: CourseChange) {
        const row = s().courses.find((c) => c.id === id);
        if (!row) throw new ConstraintViolation('course_not_found');
        if (row.status === 'ARCHIVED' && change.status && change.status !== 'ARCHIVED') {
          throw new ConstraintViolation('course_guard');
        }
        Object.assign(row, change, { updatedAt: new Date() });
        return row;
      },
      async getAssessmentConfig(versionId) {
        const row = s().assessments.find((a) => a.courseVersionId === versionId);
        return row ? structuredClone(row) : null;
      },
      async lockVersion(courseId, versionId) {
        return s().versions.find((v) => v.id === versionId && v.courseId === courseId) ?? null;
      },
      async lockPermission(id) {
        return perm(id);
      },
      async lockModule(versionId, moduleId) {
        return (
          s().modules.find((m) => m.id === moduleId && m.courseVersionId === versionId) ?? null
        );
      },
      async lockVideo(id) {
        return s().videos.find((v) => v.id === id) ?? null;
      },
      async lockSegment(id) {
        return s().segments.find((g) => g.id === id) ?? null;
      },
      async insertVideo(data: NewVideo) {
        const version = s().versions.find((v) => v.id === data.courseVersionId);
        if (version?.status !== 'DRAFT') throw new ConstraintViolation('video_guard');
        const module = s().modules.find((m) => m.id === data.moduleId);
        if (!module || module.courseVersionId !== data.courseVersionId) {
          throw new ConstraintViolation('video_module_id_course_version_id_fkey');
        }
        if (
          s().videos.some(
            (v) => v.moduleId === data.moduleId && v.sequenceOrder === data.sequenceOrder,
          )
        ) {
          throw new ConstraintViolation('video_module_id_sequence_order_key');
        }
        const now = new Date();
        const row: VideoRecord = { id: self.nextId(), ...data, createdAt: now, updatedAt: now };
        s().videos.push(row);
        return row;
      },
      async updateVideo(id, change: VideoChange) {
        const row = s().videos.find((v) => v.id === id);
        if (!row) throw new ConstraintViolation('video_not_found');
        const version = s().versions.find((v) => v.id === row.courseVersionId);
        if (version?.status !== 'DRAFT') throw new ConstraintViolation('video_guard');
        if (change.durationSeconds !== undefined) {
          const last = Math.max(
            0,
            ...s()
              .segments.filter((g) => g.videoId === id)
              .map((g) => g.endSeconds),
          );
          if (last > 0 && (change.durationSeconds === null || change.durationSeconds < last)) {
            throw new ConstraintViolation('video_duration_covers_segments');
          }
        }
        Object.assign(row, change, { updatedAt: new Date() });
        return row;
      },
      async deleteVideo(id) {
        const row = s().videos.find((v) => v.id === id);
        const version = s().versions.find((v) => v.id === row?.courseVersionId);
        if (version?.status !== 'DRAFT') throw new ConstraintViolation('video_guard');
        s().videos = s().videos.filter((v) => v.id !== id);
        // ON DELETE CASCADE
        s().segments = s().segments.filter((g) => g.videoId !== id);
      },
      async insertSegment(data: NewSegment) {
        const row: SegmentRecord = {
          id: self.nextId(),
          ...data,
          reviewComment: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        checkSegment(row, null);
        s().segments.push(row);
        return row;
      },
      async updateSegment(id, change: SegmentChange) {
        const row = s().segments.find((g) => g.id === id);
        if (!row) throw new ConstraintViolation('video_segment_not_found');
        const next = { ...row, ...change, updatedAt: new Date() };
        checkSegment(next, id);
        Object.assign(row, next);
        return row;
      },
      async deleteSegment(id) {
        const row = s().segments.find((g) => g.id === id);
        if (!row) return;
        const video = s().videos.find((v) => v.id === row.videoId);
        const version = s().versions.find((v) => v.id === video?.courseVersionId);
        if (version?.status !== 'DRAFT') throw new ConstraintViolation('segment_guard');
        s().segments = s().segments.filter((g) => g.id !== id);
      },
      async reorderVideos(moduleId, orderedIds) {
        orderedIds.forEach((id, i) => {
          const row = s().videos.find((v) => v.id === id && v.moduleId === moduleId);
          if (row) row.sequenceOrder = i + 1;
        });
      },
      async insertEntitlement(data: NewEntitlement) {
        const holder = self.users.get(data.userId);
        if (!holder || (holder.role !== 'TEACHER' && holder.role !== 'COURSE_CREATOR')) {
          throw new ConstraintViolation('ae_guard');
        }
        if (
          s().entitlements.some(
            (e) => e.userId === data.userId && (e.status === 'PENDING' || e.status === 'ACTIVE'),
          )
        ) {
          throw new ConstraintViolation('access_entitlement_open_key');
        }
        const now = new Date();
        const row: EntitlementRecord = {
          id: self.nextId(),
          ...data,
          grantedAt: now,
          revokedAt: null,
          revokedById: null,
          revocationReason: null,
        };
        s().entitlements.push(row);
        return { ...row };
      },
      async updateEntitlement(id, change: EntitlementStatusChange) {
        const row = s().entitlements.find((e) => e.id === id);
        if (!row) throw new ConstraintViolation('not found');
        const ok =
          (row.status === 'PENDING' && ['ACTIVE', 'REVOKED'].includes(change.status)) ||
          (row.status === 'ACTIVE' && ['EXPIRED', 'REVOKED'].includes(change.status));
        if (!ok) throw new ConstraintViolation('ae_guard transition');
        Object.assign(row, change);
        return { ...row };
      },
      async insertCourse(data) {
        const owner = self.users.get(data.ownerId);
        if (!owner || !owner.isActive || !['TEACHER', 'COURSE_CREATOR'].includes(owner.role)) {
          throw new ConstraintViolation('course_guard');
        }
        if (s().courses.some((c) => c.courseCode === data.courseCode)) {
          throw new ConstraintViolation('course_course_code_key');
        }
        const now = new Date();
        const row: CourseRecord = {
          id: self.nextId(),
          ...data,
          status: 'DRAFT',
          archivedAt: null,
          createdAt: now,
          updatedAt: now,
        };
        s().courses.push(row);
        return { ...row };
      },
      async updateVersionStatus(id, change: VersionStatusChange) {
        const row = s().versions.find((v) => v.id === id);
        if (!row) throw new ConstraintViolation('course_version_not_found');
        // course_version_guard: DRAFT → PUBLISHED (with hash and time), PUBLISHED → ARCHIVED.
        const allowed =
          (row.status === 'DRAFT' && change.status === 'PUBLISHED') ||
          (row.status === 'PUBLISHED' && change.status === 'ARCHIVED');
        if (!allowed) throw new ConstraintViolation('course_version_guard');
        Object.assign(row, change, { updatedAt: new Date() });
        return { ...row };
      },
      async insertVersion(data) {
        if (s().versions.some((v) => v.courseId === data.courseId && v.status === 'DRAFT')) {
          throw new ConstraintViolation('course_version_one_draft_key');
        }
        const now = new Date();
        const row: VersionRecord = {
          id: self.nextId(),
          ...data,
          status: 'DRAFT',
          contentHash: null,
          createdAt: now,
          updatedAt: now,
          publishedAt: null,
        };
        s().versions.push(row);
        return { ...row };
      },
      async insertModule(data) {
        const version = s().versions.find((v) => v.id === data.courseVersionId);
        if (version?.status !== 'DRAFT') throw new ConstraintViolation('module_guard');
        if (
          s().modules.some(
            (m) =>
              m.courseVersionId === data.courseVersionId && m.sequenceOrder === data.sequenceOrder,
          )
        ) {
          throw new ConstraintViolation('module_course_version_id_sequence_order_key');
        }
        const now = new Date();
        const row: ModuleRecord = { id: self.nextId(), ...data, createdAt: now, updatedAt: now };
        s().modules.push(row);
        return { ...row };
      },
      async insertPermission(data: NewPermission) {
        const course = s().courses.find((c) => c.id === data.courseId);
        const grantor = self.users.get(data.grantedById);
        const creator = self.users.get(data.creatorId);
        if (!course || course.status === 'ARCHIVED' || course.ownerId !== data.grantedById) {
          throw new ConstraintViolation('ccp_guard owner');
        }
        if (grantor?.role !== 'TEACHER' || creator?.role !== 'COURSE_CREATOR') {
          throw new ConstraintViolation('ccp_guard roles');
        }
        if (!data.canView) throw new ConstraintViolation('ccp_can_view_chk');
        if ((data.scopeType === 'SELECTED_MODULES') !== (data.courseVersionId !== null)) {
          throw new ConstraintViolation('ccp_scope_version_chk');
        }
        if (data.scopeType === 'SELECTED_MODULES' && data.moduleIds.length === 0) {
          throw new ConstraintViolation('ccp_require_modules');
        }
        for (const id of data.moduleIds) {
          const m = s().modules.find((x) => x.id === id);
          if (!m || m.courseVersionId !== data.courseVersionId) {
            throw new ConstraintViolation(
              'creator_permission_module_module_id_course_version_id_fkey',
            );
          }
        }
        if (
          s().permissions.some(
            (p) => p.courseId === data.courseId && p.creatorId === data.creatorId && !p.revokedAt,
          )
        ) {
          throw new ConstraintViolation('course_creator_permission_active_key');
        }
        const row: PermissionRecord = {
          id: self.nextId(),
          ...data,
          moduleIds: [...data.moduleIds],
          grantedAt: new Date(),
          revokedAt: null,
          revokedById: null,
          revocationReason: null,
        };
        s().permissions.push(row);
        return structuredClone(row);
      },
      async revokePermission(id, change) {
        const row = s().permissions.find((p) => p.id === id);
        if (!row || row.revokedAt) throw new ConstraintViolation('ccp_guard revoked');
        row.revokedAt = change.revokedAt;
        row.revokedById = change.revokedById;
        row.revocationReason = change.reason;
        return structuredClone(row);
      },
      async saveAssessmentConfig(data) {
        // Same rule as trigger assessment_config_guard: only a DRAFT version's settings change.
        const version = s().versions.find((v) => v.id === data.courseVersionId);
        if (version?.status !== 'DRAFT') throw new ConstraintViolation('assessment_config_guard');
        const now = new Date();
        const existing = s().assessments.find((a) => a.courseVersionId === data.courseVersionId);
        const row: AssessmentConfigRecord = {
          id: existing?.id ?? self.nextId(),
          ...structuredClone(data),
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        };
        s().assessments = s()
          .assessments.filter((a) => a !== existing)
          .concat(row);
        return structuredClone(row);
      },
      async audit(event) {
        s().audit.push(event);
      },
    };
    return reader;
  }

  get read(): AccessTx {
    return this.tx();
  }

  async transaction<T>(fn: (tx: AccessTx) => Promise<T>): Promise<T> {
    const snapshot = clone(this.state);
    const auditMark = this.state.audit.length;
    try {
      const result = await fn(this.tx());
      if (this.failNextCommit) {
        this.failNextCommit = false;
        throw new ConstraintViolation('simulated commit failure');
      }
      return result;
    } catch (err) {
      // Best-effort audit events are written outside the transaction (own connection in the
      // Prisma adapter), so they survive the rollback.
      const outside = this.state.audit.slice(auditMark).filter((e) => this.bestEffort.has(e));
      this.state = snapshot;
      this.state.audit.push(...outside);
      throw err;
    }
  }

  private readonly bestEffort = new Set<AuditInput>();

  async auditBestEffort(event: AuditInput): Promise<void> {
    this.bestEffort.add(event);
    this.state.audit.push(event);
  }

  /** Test helper: mark a version as published (as the future publish workflow will). */
  publishVersion(versionId: string) {
    const v = this.state.versions.find((x) => x.id === versionId)!;
    v.status = 'PUBLISHED';
    v.publishedAt = new Date();
    v.contentHash = 'a'.repeat(64);
    const c = this.state.courses.find((x) => x.id === v.courseId)!;
    c.status = 'PUBLISHED';
  }
}
