/**
 * Minimum course ownership, versioning and module use cases (Phase 2 foundation): enough to
 * create owned courses, verify ownership and demonstrate course- and module-level delegated
 * authorization. Full authoring, publishing and enrolment workflows belong to later phases.
 */
import type { AuthUser, RequestContext } from '../../auth/application/ports.js';
import {
  AccessAudit,
  courseResource,
  loadActor,
  summary,
  type PermissionView,
  type UserSummary,
} from '../../access/application/accessService.js';
import { AccessError, enforce, notFound } from '../../access/application/errors.js';
import type {
  AccessReader,
  AccessStore,
  AssessmentConfigRecord,
  Clock,
  CourseRecord,
  ModuleRecord,
  PermissionRecord,
  VersionRecord,
} from '../../access/application/ports.js';
import {
  authorizeCourse,
  authorizeSystem,
  courseCapabilities,
  type CourseAction,
} from '../../access/domain/policies.js';
import {
  normaliseRule,
  validateAssessmentSettings,
  type AssessmentSettings,
} from '../domain/assessmentConfig.js';

export interface CourseView extends CourseRecord {
  owner: UserSummary | null;
  /** The caller's relationship and the actions it may perform on this course. */
  access: { relation: 'OWNER' | 'DELEGATED'; actions: CourseAction[]; permission?: PermissionView };
  draftVersionId: string | null;
  latestVersionNumber: number | null;
}

export interface VersionView extends VersionRecord {
  modules: ModuleRecord[];
  /** True when only some modules are visible (SELECTED_MODULES delegation). */
  restricted: boolean;
}

export interface CreateCourseInput {
  title: string;
  description?: string | undefined;
  courseCode?: string | undefined;
}

export interface CreateModuleInput {
  title: string;
  description?: string | undefined;
}

export interface AssessmentConfigView {
  /** Null until the owner saves settings for this version. */
  assessmentConfig: AssessmentConfigRecord | null;
  /** True while the version is a DRAFT and the caller may change the settings. */
  editable: boolean;
}

/** Permission-view builder (provided by AccessService to avoid duplicating the mapping). */
export type PermissionViewer = (
  db: AccessReader,
  list: PermissionRecord[],
) => Promise<PermissionView[]>;

const COURSE_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export class CourseService {
  private readonly store: AccessStore;
  private readonly clock: Clock;
  private readonly permissionViews: PermissionViewer;
  private readonly randomCode: () => string;

  constructor(
    store: AccessStore,
    clock: Clock,
    permissionViews: PermissionViewer,
    randomCode: () => string = defaultCode,
  ) {
    this.store = store;
    this.clock = clock;
    this.permissionViews = permissionViews;
    this.randomCode = randomCode;
  }

  /** Owner and creator are always the signed-in user — never taken from the request. */
  async create(user: AuthUser, input: CreateCourseInput, ctx: RequestContext): Promise<CourseView> {
    const db = this.store.read;
    const actor = await loadActor(db, user, this.clock);
    enforce(authorizeSystem(actor, 'course.create'));

    const created = await this.store.transaction(async (tx) => {
      let code = input.courseCode;
      if (code) {
        if (await tx.courseCodeExists(code)) {
          throw new AccessError(409, 'COURSE_CODE_TAKEN', 'This course code is already in use.');
        }
      } else {
        for (let attempt = 0; attempt < 5 && !code; attempt++) {
          const candidate = this.randomCode();
          if (!(await tx.courseCodeExists(candidate))) code = candidate;
        }
        if (!code) throw new AccessError(409, 'COURSE_CODE_TAKEN', 'Try again.');
      }
      const course = await tx.insertCourse({
        ownerId: user.id,
        createdById: user.id,
        courseCode: code,
        title: input.title,
        description: input.description ?? null,
      });
      const version = await tx.insertVersion({
        courseId: course.id,
        versionNumber: 1,
        title: input.title,
        description: input.description ?? null,
        createdById: user.id,
      });
      await tx.audit({
        action: AccessAudit.CourseCreated,
        actorId: user.id,
        targetType: 'course',
        targetId: course.id,
        metadata: {
          ownerId: user.id,
          ownerRole: user.role,
          courseCode: code,
          versionId: version.id,
          entitlementId: actor.entitlement.entitlement?.id ?? null,
        },
        requestId: ctx.requestId,
        ip: ctx.ip,
      });
      return course;
    });
    return this.get(user, created.id);
  }

  async listOwned(user: AuthUser, limit: number, cursor?: string) {
    const db = this.store.read;
    const actor = await loadActor(db, user, this.clock);
    enforce(authorizeSystem(actor, 'course.list_owned'));
    const rows = await db.listOwnedCourses(user.id, limit + 1, cursor);
    const page = rows.slice(0, limit);
    const data = await Promise.all(page.map((c) => this.toView(db, user, c)));
    return {
      data,
      page: { nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null, limit },
    };
  }

  async get(user: AuthUser, courseId: string): Promise<CourseView> {
    const db = this.store.read;
    const course = await db.getCourse(courseId);
    if (!course) throw notFound();
    return this.toView(db, user, course);
  }

  async listVersions(user: AuthUser, courseId: string): Promise<VersionRecord[]> {
    const db = this.store.read;
    const course = await db.getCourse(courseId);
    if (!course) throw notFound();
    const actor = await loadActor(db, user, this.clock);
    enforce(authorizeCourse(actor, 'course.view', await courseResource(db, course, user.id)));
    return db.listVersions(courseId);
  }

  /** Version with the modules the caller may see (SELECTED_MODULES delegates see theirs only). */
  async getVersion(user: AuthUser, courseId: string, versionId: string): Promise<VersionView> {
    const db = this.store.read;
    const course = await db.getCourse(courseId);
    if (!course) throw notFound();
    const actor = await loadActor(db, user, this.clock);
    const resource = await courseResource(db, course, user.id);
    const decision = authorizeCourse(actor, 'course.view', resource);
    enforce(decision);
    const version = await db.getVersion(courseId, versionId);
    if (!version) throw notFound();
    const modules = await db.listModules(version.id);
    const visible =
      decision.relation === 'DELEGATED'
        ? modules.filter(
            (m) => authorizeCourse(actor, 'module.view', { ...resource, module: m }).allowed,
          )
        : modules;
    return { ...version, modules: visible, restricted: visible.length < modules.length };
  }

  async createModule(
    user: AuthUser,
    courseId: string,
    versionId: string,
    input: CreateModuleInput,
    ctx: RequestContext,
  ): Promise<ModuleRecord> {
    return this.store.transaction(async (tx) => {
      const course = await tx.lockCourse(courseId);
      if (!course) throw notFound();
      const actor = await loadActor(tx, user, this.clock);
      const decision = authorizeCourse(
        actor,
        'module.create',
        await courseResource(tx, course, user.id),
      );
      if (!decision.allowed) {
        await this.store.auditBestEffort({
          action: AccessAudit.AccessDenied,
          actorId: user.id,
          targetType: 'course',
          targetId: courseId,
          metadata: { attempted: 'module.create', status: decision.status, role: user.role },
          requestId: ctx.requestId,
          ip: ctx.ip,
        });
      }
      enforce(decision);
      const version = await tx.lockVersion(courseId, versionId);
      if (!version) throw notFound();
      if (version.status !== 'DRAFT') {
        throw new AccessError(
          409,
          'VERSION_NOT_EDITABLE',
          'Published versions are immutable. Create a new draft version to change content.',
        );
      }
      const existing = await tx.listModules(version.id);
      const nextOrder = existing.reduce((max, m) => Math.max(max, m.sequenceOrder), 0) + 1;
      const module = await tx.insertModule({
        courseVersionId: version.id,
        title: input.title,
        description: input.description ?? null,
        sequenceOrder: nextOrder,
        createdById: user.id,
      });
      await tx.audit({
        action: AccessAudit.ModuleCreated,
        actorId: user.id,
        targetType: 'module',
        targetId: module.id,
        metadata: { courseId, versionId: version.id, sequenceOrder: nextOrder },
        requestId: ctx.requestId,
        ip: ctx.ip,
      });
      return module;
    });
  }

  /** Final-assessment settings of a version (SCRUM-19). Anyone who may view the course. */
  async getAssessmentConfig(
    user: AuthUser,
    courseId: string,
    versionId: string,
  ): Promise<AssessmentConfigView> {
    const db = this.store.read;
    const course = await db.getCourse(courseId);
    if (!course) throw notFound();
    const actor = await loadActor(db, user, this.clock);
    const resource = await courseResource(db, course, user.id);
    enforce(authorizeCourse(actor, 'course.view', resource));
    const version = await db.getVersion(courseId, versionId);
    if (!version) throw notFound();
    return {
      assessmentConfig: await db.getAssessmentConfig(version.id),
      editable:
        version.status === 'DRAFT' && authorizeCourse(actor, 'course.update', resource).allowed,
    };
  }

  /**
   * Creates or replaces the final-assessment settings of a DRAFT version (SCRUM-19). Owner
   * with a course-creation entitlement only ('course.update'); delegates cannot. Published
   * versions are immutable (409). The change and its audit event commit together.
   */
  async saveAssessmentConfig(
    user: AuthUser,
    courseId: string,
    versionId: string,
    input: AssessmentSettings,
    ctx: RequestContext,
  ): Promise<AssessmentConfigRecord> {
    const settings: AssessmentSettings = { ...input, rules: input.rules.map(normaliseRule) };
    return this.store.transaction(async (tx) => {
      const course = await tx.lockCourse(courseId);
      if (!course) throw notFound();
      const actor = await loadActor(tx, user, this.clock);
      const decision = authorizeCourse(
        actor,
        'course.update',
        await courseResource(tx, course, user.id),
      );
      if (!decision.allowed) {
        await this.store.auditBestEffort({
          action: AccessAudit.AccessDenied,
          actorId: user.id,
          targetType: 'course',
          targetId: courseId,
          metadata: {
            attempted: 'assessment_config.update',
            status: decision.status,
            role: user.role,
          },
          requestId: ctx.requestId,
          ip: ctx.ip,
        });
      }
      enforce(decision);
      const version = await tx.lockVersion(courseId, versionId);
      if (!version) throw notFound();
      if (version.status !== 'DRAFT') {
        throw new AccessError(
          409,
          'VERSION_NOT_EDITABLE',
          'Published versions are immutable. Create a new draft version to change the assessment.',
        );
      }
      const problems = validateAssessmentSettings(settings);
      if (problems.length) {
        throw new AccessError(
          422,
          'INVALID_ASSESSMENT_CONFIG',
          problems.map((p) => `${p.field}: ${p.message}`).join(' '),
        );
      }
      const before = await tx.getAssessmentConfig(version.id);
      const saved = await tx.saveAssessmentConfig({
        ...settings,
        courseVersionId: version.id,
        updatedById: user.id,
      });
      await tx.audit({
        action: AccessAudit.AssessmentConfigUpdated,
        actorId: user.id,
        targetType: 'course_version',
        targetId: version.id,
        metadata: {
          courseId,
          assessmentConfigId: saved.id,
          before: before ? settingsOf(before) : null,
          after: settingsOf(saved),
        },
        requestId: ctx.requestId,
        ip: ctx.ip,
      });
      return saved;
    });
  }

  private async toView(
    db: AccessReader,
    user: AuthUser,
    course: CourseRecord,
  ): Promise<CourseView> {
    const actor = await loadActor(db, user, this.clock);
    const resource = await courseResource(db, course, user.id);
    const decision = authorizeCourse(actor, 'course.view', resource);
    enforce(decision);
    const [owner, versions] = await Promise.all([
      db.getUser(course.ownerId),
      db.listVersions(course.id),
    ]);
    const permission =
      decision.relation === 'DELEGATED' && resource.delegation
        ? (await this.permissionViews(db, [resource.delegation]))[0]
        : undefined;
    return {
      ...course,
      owner: summary(owner),
      access: {
        relation: decision.relation ?? 'OWNER',
        actions: courseCapabilities(actor, resource),
        ...(permission ? { permission } : {}),
      },
      draftVersionId: versions.find((v) => v.status === 'DRAFT')?.id ?? null,
      latestVersionNumber: versions.reduce<number | null>(
        (max, v) => (max === null || v.versionNumber > max ? v.versionNumber : max),
        null,
      ),
    };
  }
}

/** The audited part of a config (no ids or timestamps). */
function settingsOf(c: AssessmentConfigRecord): AssessmentSettings {
  return {
    passMarkPercent: c.passMarkPercent,
    maxAttempts: c.maxAttempts,
    questionCount: c.questionCount,
    selectionMode: c.selectionMode,
    questionBankId: c.questionBankId,
    rules: c.rules,
  };
}

function defaultCode(): string {
  let suffix = '';
  for (let i = 0; i < 6; i++) {
    suffix += COURSE_CODE_ALPHABET[Math.floor(Math.random() * COURSE_CODE_ALPHABET.length)];
  }
  return `EC-${suffix}`;
}
