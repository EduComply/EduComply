/**
 * Use cases for access entitlements (Admin), Teacher → Course Creator delegation and the
 * effective-permission summary. Each protected use case follows Architecture V2.1:
 * authenticate (done by the HTTP guard) → load minimum scope metadata → authorize with the
 * central policies → only then read full data or change state. State changes and their audit
 * events are written in one transaction.
 */
import { AuditAction } from '../../audit/domain/auditActions.js';
import type { AuthUser, RequestContext } from '../../auth/application/ports.js';
import { isEntitlementEligibleRole } from '../domain/entitlements.js';
import {
  effectiveEntitlementOf,
  isDueForExpiry,
  validateEntitlementTerms,
  type EffectiveEntitlement,
  type EntitlementRecord,
  type EntitlementStatus,
} from '../domain/entitlements.js';
import {
  DELEGATION_ERROR_TEXT,
  validateDelegation,
  type DelegationFlags,
} from '../domain/delegation.js';
import {
  authorizeCourse,
  authorizeSystem,
  systemCapabilities,
  type Actor,
  type CourseResource,
  type ScopeType,
  type SystemAction,
} from '../domain/policies.js';
import { AccessError, enforce, notFound } from './errors.js';
import type {
  AccessReader,
  AccessStore,
  AccessTx,
  AuditInput,
  Clock,
  CourseRecord,
  EntitlementQuery,
  PermissionRecord,
  UserBrief,
} from './ports.js';

/** Audit action names written by these use cases (same values as audit/domain AuditAction). */
export const AccessAudit = {
  EntitlementGranted: AuditAction.EntitlementGranted,
  EntitlementActivated: AuditAction.EntitlementActivated,
  EntitlementRevoked: AuditAction.EntitlementRevoked,
  EntitlementExpired: AuditAction.EntitlementExpired,
  PermissionGranted: AuditAction.CreatorPermissionGranted,
  PermissionUpdated: AuditAction.CreatorPermissionUpdated,
  PermissionRevoked: AuditAction.CreatorPermissionRevoked,
  CourseCreated: AuditAction.CourseCreated,
  CourseUpdated: AuditAction.CourseUpdated,
  CourseArchived: AuditAction.CourseArchived,
  VersionCreated: AuditAction.CourseVersionCreated,
  VersionPublished: AuditAction.CourseVersionPublished,
  ModuleCreated: AuditAction.ModuleCreated,
  VideoCreated: AuditAction.VideoCreated,
  VideoUpdated: AuditAction.VideoUpdated,
  VideoDeleted: AuditAction.VideoDeleted,
  VideosReordered: AuditAction.VideosReordered,
  SegmentCreated: AuditAction.SegmentCreated,
  SegmentUpdated: AuditAction.SegmentUpdated,
  SegmentDeleted: AuditAction.SegmentDeleted,
  SegmentSubmitted: AuditAction.SegmentSubmitted,
  SegmentApproved: AuditAction.SegmentApproved,
  SegmentRejected: AuditAction.SegmentRejected,
  AccessDenied: AuditAction.AccessDenied,
  AssessmentConfigUpdated: AuditAction.AssessmentConfigUpdated,
} as const;

// ── Views ──────────────────────────────────────────────────────────────────────────────────

export interface UserSummary {
  id: string;
  displayName: string;
  email: string;
}

export const summary = (u: UserBrief | undefined | null): UserSummary | null =>
  u ? { id: u.id, displayName: u.fullName, email: u.email } : null;

export interface EntitlementView {
  id: string;
  user: UserSummary | null;
  status: EntitlementStatus;
  /** Status as it applies now (an ACTIVE row past its expiry reads EXPIRED). */
  effectiveStatus: EffectiveEntitlement['state'];
  effective: boolean;
  canCreateCourse: boolean;
  canPublishCourse: boolean;
  source: EntitlementRecord['source'];
  validFrom: Date;
  expiresAt: Date | null;
  grantedAt: Date;
  grantedBy: UserSummary | null;
  grantReason: string | null;
  activatedAt: Date | null;
  revokedAt: Date | null;
  revokedBy: UserSummary | null;
  revocationReason: string | null;
}

export interface PermissionView {
  id: string;
  courseId: string;
  courseTitle: string | null;
  courseCode: string | null;
  courseStatus: CourseRecord['status'] | null;
  creator: UserSummary | null;
  grantedBy: UserSummary | null;
  scopeType: ScopeType;
  courseVersionId: string | null;
  modules: Array<{ id: string; title: string; sequenceOrder: number }>;
  canView: boolean;
  canEditVideos: boolean;
  canEditQuizzes: boolean;
  canSubmit: boolean;
  status: 'ACTIVE' | 'REVOKED';
  grantedAt: Date;
  revokedAt: Date | null;
  revocationReason: string | null;
  supersedesId: string | null;
}

export interface DelegationInput extends DelegationFlags {
  scopeType: ScopeType;
  courseVersionId?: string | undefined;
  moduleIds?: string[] | undefined;
  reason?: string | undefined;
}

export interface EntitlementInput {
  canCreateCourse: boolean;
  canPublishCourse: boolean;
  activate: boolean;
  validFrom?: Date | undefined;
  expiresAt?: Date | null | undefined;
  reason: string;
}

const ctxAudit = (ctx: RequestContext) => ({ requestId: ctx.requestId, ip: ctx.ip });

// ── Shared helpers ─────────────────────────────────────────────────────────────────────────

/** Builds the policy actor from the database at server time (never from the request). */
export async function loadActor(db: AccessReader, user: AuthUser, clock: Clock): Promise<Actor> {
  const entitlements = await db.listEntitlements(user.id);
  return {
    id: user.id,
    role: user.role,
    isActive: user.isActive,
    entitlement: effectiveEntitlementOf(entitlements, user, clock.now()),
  };
}

export async function courseResource(
  db: AccessReader,
  course: CourseRecord,
  actorId: string,
): Promise<CourseResource & { delegation: PermissionRecord | null }> {
  const [owner, delegation] = await Promise.all([
    db.getUser(course.ownerId),
    db.getActivePermission(course.id, actorId),
  ]);
  return {
    course: {
      id: course.id,
      ownerId: course.ownerId,
      ownerRole: owner?.role ?? null,
      status: course.status,
    },
    delegation,
  };
}

/**
 * Locks the Teacher's and the Course Creator's user rows (FOR SHARE, in id order) and returns
 * the grantor as the policy should see them *now*. A concurrent role change (an UPDATE of the
 * same row) therefore either commits first — and this transaction then sees the new role — or
 * waits until this grant has committed and then revokes it in its own transaction. Without the
 * lock both commit and an active grant survives the role change (review finding F-01).
 */
async function lockDelegationParties(
  tx: AccessTx,
  teacher: AuthUser,
  creatorId: string,
): Promise<{ grantor: AuthUser; recipient: UserBrief | null }> {
  const locked = new Map(
    (await tx.lockUsersForShare([teacher.id, creatorId])).map((u) => [u.id, u]),
  );
  const current = locked.get(teacher.id);
  return {
    grantor: current
      ? { ...teacher, role: current.role, isActive: current.isActive }
      : { ...teacher, isActive: false },
    recipient: locked.get(creatorId) ?? null,
  };
}

export class AccessService {
  private readonly store: AccessStore;
  private readonly clock: Clock;

  constructor(store: AccessStore, clock: Clock) {
    this.store = store;
    this.clock = clock;
  }

  // ── Denied attempts ──────────────────────────────────────────────────────────────────────

  /** Records a denied state-changing attempt on a protected resource (best effort). */
  private async denied(
    actor: AuthUser,
    action: string,
    target: { type: string; id: string },
    error: unknown,
    ctx: RequestContext,
  ): Promise<never> {
    if (error instanceof AccessError && (error.status === 403 || error.status === 404)) {
      await this.store.auditBestEffort({
        action: AccessAudit.AccessDenied,
        actorId: actor.id,
        targetType: target.type,
        targetId: target.id,
        metadata: { attempted: action, status: error.status, code: error.code, role: actor.role },
        ...ctxAudit(ctx),
      });
    }
    throw error;
  }

  private async system(user: AuthUser, action: SystemAction): Promise<Actor> {
    const actor = await loadActor(this.store.read, user, this.clock);
    enforce(authorizeSystem(actor, action));
    return actor;
  }

  // ── Views ────────────────────────────────────────────────────────────────────────────────

  private async entitlementViews(
    db: AccessReader,
    list: EntitlementRecord[],
  ): Promise<EntitlementView[]> {
    const ids = new Set<string>();
    for (const e of list) {
      ids.add(e.userId);
      if (e.grantedById) ids.add(e.grantedById);
      if (e.revokedById) ids.add(e.revokedById);
    }
    const users = new Map((await db.getUsers([...ids])).map((u) => [u.id, u]));
    const now = this.clock.now();
    return list.map((e) => {
      const holder = users.get(e.userId);
      const evaluation = effectiveEntitlementOf(
        [e],
        holder
          ? { role: holder.role, isActive: holder.isActive }
          : { role: 'LEARNER', isActive: false },
        now,
      );
      return {
        id: e.id,
        user: summary(holder),
        status: e.status,
        effectiveStatus: evaluation.state,
        effective: evaluation.effective,
        canCreateCourse: e.canCreateCourse,
        canPublishCourse: e.canPublishCourse,
        source: e.source,
        validFrom: e.validFrom,
        expiresAt: e.expiresAt,
        grantedAt: e.grantedAt,
        grantedBy: summary(e.grantedById ? users.get(e.grantedById) : null),
        grantReason: e.grantReason,
        activatedAt: e.activatedAt,
        revokedAt: e.revokedAt,
        revokedBy: summary(e.revokedById ? users.get(e.revokedById) : null),
        revocationReason: e.revocationReason,
      };
    });
  }

  async permissionViews(db: AccessReader, list: PermissionRecord[]): Promise<PermissionView[]> {
    const userIds = new Set<string>();
    const courseIds = new Set<string>();
    const moduleIds = new Set<string>();
    for (const p of list) {
      userIds.add(p.creatorId);
      userIds.add(p.grantedById);
      courseIds.add(p.courseId);
      p.moduleIds.forEach((m) => moduleIds.add(m));
    }
    const [users, courses, modules] = await Promise.all([
      db.getUsers([...userIds]),
      db.getCourses([...courseIds]),
      db.getModules([...moduleIds]),
    ]);
    const u = new Map(users.map((x) => [x.id, x]));
    const c = new Map(courses.map((x) => [x.id, x]));
    const m = new Map(modules.map((x) => [x.id, x]));
    return list.map((p) => {
      const course = c.get(p.courseId);
      return {
        id: p.id,
        courseId: p.courseId,
        courseTitle: course?.title ?? null,
        courseCode: course?.courseCode ?? null,
        courseStatus: course?.status ?? null,
        creator: summary(u.get(p.creatorId)),
        grantedBy: summary(u.get(p.grantedById)),
        scopeType: p.scopeType,
        courseVersionId: p.courseVersionId,
        modules: p.moduleIds
          .map((id) => m.get(id))
          .filter((x): x is NonNullable<typeof x> => !!x)
          .sort((a, b) => a.sequenceOrder - b.sequenceOrder)
          .map((x) => ({ id: x.id, title: x.title, sequenceOrder: x.sequenceOrder })),
        canView: p.canView,
        canEditVideos: p.canEditVideos,
        canEditQuizzes: p.canEditQuizzes,
        canSubmit: p.canSubmit,
        status: p.revokedAt ? 'REVOKED' : 'ACTIVE',
        grantedAt: p.grantedAt,
        revokedAt: p.revokedAt,
        revocationReason: p.revocationReason,
        supersedesId: p.supersedesId,
      };
    });
  }

  // ── Effective permissions (GET /me/permissions) ──────────────────────────────────────────

  async myPermissions(user: AuthUser) {
    const db = this.store.read;
    const actor = await loadActor(db, user, this.clock);
    const ent = actor.entitlement;
    const [delegated, owned] = await Promise.all([
      user.role === 'COURSE_CREATOR'
        ? db.listActivePermissionsForCreator(user.id)
        : Promise.resolve([]),
      user.role === 'TEACHER' || user.role === 'COURSE_CREATOR'
        ? db.countOwnedCourses(user.id)
        : Promise.resolve(0),
    ]);
    const delegatedCourses = delegated.length
      ? (await db.getCourses(delegated.map((p) => p.courseId))).filter(
          (c) => c.status !== 'ARCHIVED',
        ).length
      : 0;
    return {
      role: user.role,
      accountActive: user.isActive,
      capabilities: systemCapabilities(actor),
      entitlement: {
        status: ent.state,
        effective: ent.effective,
        canCreateCourse: ent.canCreateCourse,
        canPublishCourse: ent.canPublishCourse,
        validFrom: ent.entitlement?.validFrom ?? null,
        expiresAt: ent.entitlement?.expiresAt ?? null,
      },
      independentAccess: user.role === 'COURSE_CREATOR' && ent.effective && ent.canCreateCourse,
      delegatedCourseCount: delegatedCourses,
      ownedCourseCount: owned,
    };
  }

  async myEntitlements(user: AuthUser): Promise<EntitlementView[]> {
    const db = this.store.read;
    const list = await db.listEntitlements(user.id);
    return this.entitlementViews(db, list);
  }

  // ── Admin: entitlements ──────────────────────────────────────────────────────────────────

  async searchEntitlements(admin: AuthUser, query: EntitlementQuery) {
    await this.system(admin, 'entitlement.manage');
    const db = this.store.read;
    const rows = await db.searchEntitlements({ ...query, limit: query.limit + 1 });
    const data = await this.entitlementViews(db, rows.slice(0, query.limit));
    const nextCursor = rows.length > query.limit ? (data.at(-1)?.id ?? null) : null;
    return { data, page: { nextCursor, limit: query.limit } };
  }

  async userEntitlements(admin: AuthUser, userId: string): Promise<EntitlementView[]> {
    await this.system(admin, 'entitlement.manage');
    const db = this.store.read;
    if (!(await db.getUser(userId))) throw notFound('User not found.');
    return this.entitlementViews(db, await db.listEntitlements(userId));
  }

  /**
   * Admin authorization of course creation / publishing. An authorization record, never a
   * payment. The user row is locked so concurrent grants for one user are serialised; the
   * partial unique index (one open entitlement per user) is the final guarantee.
   */
  async grantEntitlement(
    admin: AuthUser,
    userId: string,
    input: EntitlementInput,
    ctx: RequestContext,
  ): Promise<EntitlementView> {
    await this.system(admin, 'entitlement.manage');
    const now = this.clock.now();
    const validFrom = input.validFrom ?? now;
    const expiresAt = input.expiresAt ?? null;
    const termsError = validateEntitlementTerms(
      {
        canCreateCourse: input.canCreateCourse,
        canPublishCourse: input.canPublishCourse,
        validFrom,
        expiresAt,
      },
      now,
    );
    if (termsError) throw new AccessError(422, 'INVALID_TERMS', TERMS_TEXT[termsError]);

    const created = await this.store.transaction(async (tx) => {
      const holder = await tx.lockUser(userId);
      if (!holder) throw notFound('User not found.');
      if (!isEntitlementEligibleRole(holder.role)) {
        throw new AccessError(
          422,
          'ENTITLEMENT_NOT_ELIGIBLE',
          'Only Teachers and Course Creators can receive course creation entitlements.',
        );
      }
      if (!holder.isActive) {
        throw new AccessError(422, 'INACTIVE_USER', 'Activate the account first.');
      }
      for (const open of (await tx.listEntitlements(userId)).filter(
        (e) => e.status === 'PENDING' || e.status === 'ACTIVE',
      )) {
        if (!isDueForExpiry(open, now)) {
          throw new AccessError(
            409,
            'ENTITLEMENT_EXISTS',
            'The user already has a pending or active entitlement. Revoke it first.',
          );
        }
        await tx.updateEntitlement(open.id, { status: 'EXPIRED' });
        await tx.audit({
          action: AccessAudit.EntitlementExpired,
          actorId: admin.id,
          targetType: 'entitlement',
          targetId: open.id,
          metadata: { userId, expiresAt: open.expiresAt?.toISOString() ?? null },
          ...ctxAudit(ctx),
        });
      }
      const entitlement = await tx.insertEntitlement({
        userId,
        grantedById: admin.id,
        source: 'ADMIN_AUTHORIZATION',
        canCreateCourse: input.canCreateCourse,
        canPublishCourse: input.canPublishCourse,
        status: input.activate ? 'ACTIVE' : 'PENDING',
        validFrom,
        expiresAt,
        grantReason: input.reason,
        activatedAt: input.activate ? now : null,
        activatedById: input.activate ? admin.id : null,
      });
      await tx.audit({
        action: AccessAudit.EntitlementGranted,
        actorId: admin.id,
        targetType: 'entitlement',
        targetId: entitlement.id,
        reason: input.reason,
        metadata: {
          userId,
          role: holder.role,
          status: entitlement.status,
          canCreateCourse: entitlement.canCreateCourse,
          canPublishCourse: entitlement.canPublishCourse,
          validFrom: validFrom.toISOString(),
          expiresAt: expiresAt?.toISOString() ?? null,
          source: 'ADMIN_AUTHORIZATION',
        },
        ...ctxAudit(ctx),
      });
      return entitlement;
    });
    return (await this.entitlementViews(this.store.read, [created]))[0]!;
  }

  /**
   * The activation boundary. Today the only trusted activation is an Admin authorization;
   * the future payment module will call `activatePending` with a verified payment instead.
   * A browser can never activate an entitlement by itself.
   */
  async activateEntitlement(
    admin: AuthUser,
    entitlementId: string,
    reason: string,
    ctx: RequestContext,
  ): Promise<EntitlementView> {
    await this.system(admin, 'entitlement.manage');
    const updated = await this.store.transaction((tx) =>
      activatePending(
        tx,
        entitlementId,
        { kind: 'ADMIN_AUTHORIZATION', adminId: admin.id, reason },
        this.clock,
        ctx,
      ),
    );
    return (await this.entitlementViews(this.store.read, [updated]))[0]!;
  }

  async revokeEntitlement(
    admin: AuthUser,
    entitlementId: string,
    reason: string,
    ctx: RequestContext,
  ): Promise<EntitlementView> {
    await this.system(admin, 'entitlement.manage');
    const updated = await this.store.transaction(async (tx) => {
      const current = await tx.lockEntitlement(entitlementId);
      if (!current) throw notFound('Entitlement not found.');
      if (current.status !== 'PENDING' && current.status !== 'ACTIVE') {
        throw new AccessError(
          409,
          'INVALID_STATE',
          `A ${current.status} entitlement cannot be revoked.`,
        );
      }
      const revoked = await tx.updateEntitlement(entitlementId, {
        status: 'REVOKED',
        revokedAt: this.clock.now(),
        revokedById: admin.id,
        revocationReason: reason,
      });
      await tx.audit({
        action: AccessAudit.EntitlementRevoked,
        actorId: admin.id,
        targetType: 'entitlement',
        targetId: entitlementId,
        reason,
        metadata: { userId: current.userId, from: current.status },
        ...ctxAudit(ctx),
      });
      return revoked;
    });
    return (await this.entitlementViews(this.store.read, [updated]))[0]!;
  }

  // ── Teacher → Course Creator delegation ───────────────────────────────────────────────────

  /** Minimal directory of active Course Creators (id, name, email only). */
  async courseCreatorDirectory(teacher: AuthUser, q: string | undefined, limit: number) {
    await this.system(teacher, 'delegation.directory');
    return (await this.store.read.searchCourseCreators(q, limit)).map((u) => summary(u)!);
  }

  async listCoursePermissions(
    teacher: AuthUser,
    courseId: string,
    includeRevoked: boolean,
  ): Promise<PermissionView[]> {
    const db = this.store.read;
    const course = await db.getCourse(courseId);
    if (!course) throw notFound();
    const actor = await loadActor(db, teacher, this.clock);
    enforce(authorizeCourse(actor, 'delegation.view', await courseResource(db, course, actor.id)));
    return this.permissionViews(db, await db.listPermissionsForCourse(courseId, includeRevoked));
  }

  async grantPermission(
    teacher: AuthUser,
    courseId: string,
    creatorId: string,
    input: DelegationInput,
    ctx: RequestContext,
  ): Promise<PermissionView> {
    try {
      const created = await this.store.transaction(async (tx) => {
        const course = await tx.lockCourse(courseId);
        if (!course) throw notFound();
        const { grantor, recipient } = await lockDelegationParties(tx, teacher, creatorId);
        const actor = await loadActor(tx, grantor, this.clock);
        enforce(
          authorizeCourse(actor, 'delegation.manage', await courseResource(tx, course, actor.id)),
        );
        this.checkRecipient(recipient);
        const scope = await this.validateScope(tx, course.id, input);
        if (await tx.getActivePermission(course.id, creatorId)) {
          throw new AccessError(
            409,
            'PERMISSION_EXISTS',
            'This Course Creator already has access to the course. Update the existing grant.',
          );
        }
        const permission = await tx.insertPermission({
          courseId: course.id,
          creatorId,
          grantedById: teacher.id,
          ...flagsOf(input),
          ...scope,
          supersedesId: null,
        });
        await tx.audit({
          action: AccessAudit.PermissionGranted,
          actorId: teacher.id,
          targetType: 'creator_permission',
          targetId: permission.id,
          reason: input.reason ?? null,
          metadata: { courseId: course.id, creatorId, ...describeGrant(permission) },
          ...ctxAudit(ctx),
        });
        return permission;
      });
      return (await this.permissionViews(this.store.read, [created]))[0]!;
    } catch (err) {
      return this.denied(teacher, 'delegation.manage', { type: 'course', id: courseId }, err, ctx);
    }
  }

  /** Changes scope or flags by revoking the grant (SUPERSEDED) and inserting a new one. */
  async updatePermission(
    teacher: AuthUser,
    permissionId: string,
    input: DelegationInput,
    ctx: RequestContext,
  ): Promise<PermissionView> {
    try {
      const created = await this.store.transaction(async (tx) => {
        const current = await tx.lockPermission(permissionId);
        if (!current) throw notFound();
        const course = await tx.lockCourse(current.courseId);
        if (!course) throw notFound();
        const { grantor, recipient } = await lockDelegationParties(tx, teacher, current.creatorId);
        const actor = await loadActor(tx, grantor, this.clock);
        enforce(
          authorizeCourse(actor, 'delegation.manage', await courseResource(tx, course, actor.id)),
        );
        if (current.revokedAt) {
          throw new AccessError(409, 'PERMISSION_REVOKED', 'A revoked grant cannot be changed.');
        }
        this.checkRecipient(recipient);
        const scope = await this.validateScope(tx, course.id, input);
        await tx.revokePermission(current.id, {
          revokedAt: this.clock.now(),
          revokedById: teacher.id,
          reason: 'SUPERSEDED',
        });
        const next = await tx.insertPermission({
          courseId: course.id,
          creatorId: current.creatorId,
          grantedById: teacher.id,
          ...flagsOf(input),
          ...scope,
          supersedesId: current.id,
        });
        await tx.audit({
          action: AccessAudit.PermissionUpdated,
          actorId: teacher.id,
          targetType: 'creator_permission',
          targetId: next.id,
          reason: input.reason ?? null,
          metadata: {
            courseId: course.id,
            creatorId: current.creatorId,
            supersedesId: current.id,
            before: describeGrant(current),
            after: describeGrant(next),
          },
          ...ctxAudit(ctx),
        });
        return next;
      });
      return (await this.permissionViews(this.store.read, [created]))[0]!;
    } catch (err) {
      return this.denied(
        teacher,
        'delegation.manage',
        { type: 'creator_permission', id: permissionId },
        err,
        ctx,
      );
    }
  }

  async revokePermission(
    teacher: AuthUser,
    permissionId: string,
    reason: string,
    ctx: RequestContext,
  ): Promise<PermissionView> {
    try {
      const revoked = await this.store.transaction(async (tx) => {
        const current = await tx.lockPermission(permissionId);
        if (!current) throw notFound();
        const course = await tx.lockCourse(current.courseId);
        if (!course) throw notFound();
        const actor = await loadActor(tx, teacher, this.clock);
        enforce(
          authorizeCourse(actor, 'delegation.revoke', await courseResource(tx, course, actor.id)),
        );
        if (current.revokedAt) {
          throw new AccessError(409, 'PERMISSION_REVOKED', 'The grant is already revoked.');
        }
        const result = await tx.revokePermission(current.id, {
          revokedAt: this.clock.now(),
          revokedById: teacher.id,
          reason,
        });
        await tx.audit({
          action: AccessAudit.PermissionRevoked,
          actorId: teacher.id,
          targetType: 'creator_permission',
          targetId: current.id,
          reason,
          metadata: { courseId: course.id, creatorId: current.creatorId },
          ...ctxAudit(ctx),
        });
        return result;
      });
      return (await this.permissionViews(this.store.read, [revoked]))[0]!;
    } catch (err) {
      return this.denied(
        teacher,
        'delegation.revoke',
        { type: 'creator_permission', id: permissionId },
        err,
        ctx,
      );
    }
  }

  /** Course Creator: active delegated grants on non-archived courses. */
  async myDelegatedAccess(creator: AuthUser): Promise<PermissionView[]> {
    await this.system(creator, 'delegation.list_received');
    const db = this.store.read;
    const views = await this.permissionViews(
      db,
      await db.listActivePermissionsForCreator(creator.id),
    );
    return views.filter((v) => v.courseStatus !== null && v.courseStatus !== 'ARCHIVED');
  }

  /** Teacher: active grants across the Teacher's own courses. */
  async grantedByMe(teacher: AuthUser): Promise<PermissionView[]> {
    if (teacher.role !== 'TEACHER' || !teacher.isActive) {
      throw new AccessError(403, 'FORBIDDEN', 'Only Teachers delegate course content.');
    }
    const db = this.store.read;
    return this.permissionViews(db, await db.listActivePermissionsOnOwnedCourses(teacher.id));
  }

  /** `recipient` must come from `lockDelegationParties` (row locked, current role). */
  private checkRecipient(recipient: UserBrief | null) {
    if (!recipient || recipient.role !== 'COURSE_CREATOR' || !recipient.isActive) {
      throw new AccessError(
        422,
        'RECIPIENT_NOT_ELIGIBLE',
        'Access can only be granted to an active Course Creator.',
      );
    }
  }

  private async validateScope(tx: AccessTx, courseId: string, input: DelegationInput) {
    const [versions, modules] = await Promise.all([
      tx.listVersions(courseId),
      input.moduleIds?.length ? tx.findModulesInCourse(courseId, input.moduleIds) : [],
    ]);
    const result = validateDelegation(
      input,
      versions.map((v) => v.id),
      modules,
    );
    if (!result.ok)
      throw new AccessError(422, 'INVALID_SCOPE', DELEGATION_ERROR_TEXT[result.error]);
    return result.scope;
  }
}

// ── Activation boundary (also used by the development fixture CLI) ─────────────────────────

export type TrustedActivation =
  | { kind: 'ADMIN_AUTHORIZATION'; adminId: string; reason: string }
  | { kind: 'DEVELOPMENT_FIXTURE'; operator: string; reason: string };

/**
 * Activates a PENDING entitlement inside the caller's transaction. The only entry point that
 * turns an entitlement ACTIVE after creation. The future payment module adds a
 * `{ kind: 'PAYMENT_VERIFIED', paymentId }` variant here — the authorization model and the
 * policies do not change.
 */
export async function activatePending(
  tx: AccessTx,
  entitlementId: string,
  activation: TrustedActivation,
  clock: Clock,
  ctx: RequestContext = {},
): Promise<EntitlementRecord> {
  const current = await tx.lockEntitlement(entitlementId);
  if (!current) throw notFound('Entitlement not found.');
  if (current.status !== 'PENDING') {
    throw new AccessError(
      409,
      'INVALID_STATE',
      `A ${current.status} entitlement cannot be activated.`,
    );
  }
  const now = clock.now();
  if (current.expiresAt && current.expiresAt.getTime() <= now.getTime()) {
    throw new AccessError(409, 'ENTITLEMENT_EXPIRED', 'The entitlement has already expired.');
  }
  const holder = await tx.lockUser(current.userId);
  if (!holder || !isEntitlementEligibleRole(holder.role)) {
    throw new AccessError(
      422,
      'ENTITLEMENT_NOT_ELIGIBLE',
      'Only Teachers and Course Creators can hold course creation entitlements.',
    );
  }
  const actorId = activation.kind === 'ADMIN_AUTHORIZATION' ? activation.adminId : null;
  const updated = await tx.updateEntitlement(entitlementId, {
    status: 'ACTIVE',
    activatedAt: now,
    activatedById: actorId,
  });
  await tx.audit({
    action: AccessAudit.EntitlementActivated,
    actorId,
    targetType: 'entitlement',
    targetId: entitlementId,
    reason: activation.reason,
    metadata: {
      userId: current.userId,
      activation: activation.kind,
      ...(activation.kind === 'DEVELOPMENT_FIXTURE' ? { operator: activation.operator } : {}),
    },
    ...ctxAudit(ctx),
  });
  return updated;
}

/**
 * Role-change hook (runs inside PrismaUserAdmin.changeRole's transaction). Leaving
 * COURSE_CREATOR revokes the user's delegated grants; leaving TEACHER revokes the grants they
 * issued on their courses (nobody could manage or revoke them otherwise); leaving either
 * revokes open entitlements. A later re-grant of the role therefore restores nothing.
 */
export async function revokeAccessOnRoleChange(
  tx: AccessTx,
  input: {
    userId: string;
    actorId: string | null;
    fromRole: string;
    toRole: string;
    reason: string;
  },
  clock: Clock,
  ctx: RequestContext = {},
): Promise<void> {
  if (input.fromRole === input.toRole) return;
  const now = clock.now();
  const reason = `ROLE_CHANGED: ${input.fromRole} → ${input.toRole}`;
  const revokeGrants = async (grants: PermissionRecord[]) => {
    for (const grant of grants) {
      await tx.revokePermission(grant.id, { revokedAt: now, revokedById: input.actorId, reason });
      await tx.audit({
        action: AccessAudit.PermissionRevoked,
        actorId: input.actorId,
        targetType: 'creator_permission',
        targetId: grant.id,
        reason,
        metadata: { courseId: grant.courseId, creatorId: grant.creatorId, cause: 'role_change' },
        ...ctxAudit(ctx),
      });
    }
  };

  if (input.fromRole === 'COURSE_CREATOR') {
    await revokeGrants(await tx.listActivePermissionsForCreator(input.userId));
  }
  if (input.fromRole === 'TEACHER') {
    await revokeGrants(await tx.listActivePermissionsOnOwnedCourses(input.userId));
  }
  if (input.fromRole === 'COURSE_CREATOR' || input.fromRole === 'TEACHER') {
    for (const e of await tx.listEntitlements(input.userId)) {
      if (e.status !== 'PENDING' && e.status !== 'ACTIVE') continue;
      await tx.updateEntitlement(e.id, {
        status: 'REVOKED',
        revokedAt: now,
        revokedById: input.actorId,
        revocationReason: reason,
      });
      await tx.audit({
        action: AccessAudit.EntitlementRevoked,
        actorId: input.actorId,
        targetType: 'entitlement',
        targetId: e.id,
        reason,
        metadata: { userId: input.userId, from: e.status, cause: 'role_change' },
        ...ctxAudit(ctx),
      });
    }
  }
}

function flagsOf(input: DelegationFlags) {
  return {
    canView: input.canView,
    canEditVideos: input.canEditVideos,
    canEditQuizzes: input.canEditQuizzes,
    canSubmit: input.canSubmit,
  };
}

function describeGrant(p: PermissionRecord) {
  return {
    scopeType: p.scopeType,
    courseVersionId: p.courseVersionId,
    moduleIds: p.moduleIds,
    canView: p.canView,
    canEditVideos: p.canEditVideos,
    canEditQuizzes: p.canEditQuizzes,
    canSubmit: p.canSubmit,
  };
}

const TERMS_TEXT = {
  NOTHING_GRANTED: 'Grant course creation, publishing or both.',
  PUBLISH_REQUIRES_CREATE: 'Publishing requires course creation as well.',
  EXPIRY_BEFORE_START: 'The expiry must be after the start of validity.',
  EXPIRY_IN_PAST: 'The expiry must be in the future.',
} as const;

export type { AuditInput };
