/**
 * SCRUM-17 — video lessons inside modules of a course version (ER v4 VIDEO).
 *
 * Who may do what (policies.ts, unchanged):
 *  - view: the owner, or a delegate whose scope includes the module (`module.view`);
 *  - add, edit, reorder, remove: the owner with a course-creation entitlement, or a delegated
 *    Course Creator with "edit videos" on that module (`content.edit_videos`).
 * Lessons change only in DRAFT versions (409 VERSION_NOT_EDITABLE here, `video_guard` in the
 * database). Every change is audited in the same transaction; denied attempts best effort.
 */
import type { AuthUser, RequestContext } from '../../auth/application/ports.js';
import { AccessAudit, courseResource, loadActor } from '../../access/application/accessService.js';
import { AccessError, enforce, notFound } from '../../access/application/errors.js';
import type {
  AccessReader,
  AccessStore,
  AccessTx,
  Clock,
  CourseRecord,
  ModuleRecord,
  VersionRecord,
  VideoChange,
  VideoRecord,
} from '../../access/application/ports.js';
import { authorizeCourse, type CourseAction } from '../../access/domain/policies.js';

export interface CreateVideoInput {
  title: string;
  description?: string | undefined;
  durationSeconds?: number | undefined;
  storageKey?: string | undefined;
  requiredWatchPercent?: number | undefined;
}

export interface UpdateVideoInput {
  title?: string | undefined;
  description?: string | null | undefined;
  durationSeconds?: number | null | undefined;
  storageKey?: string | null | undefined;
  requiredWatchPercent?: number | undefined;
}

const notEditable = () =>
  new AccessError(
    409,
    'VERSION_NOT_EDITABLE',
    'Published versions are immutable. Create a new draft version to change content.',
  );

export class VideoService {
  private readonly store: AccessStore;
  private readonly clock: Clock;

  constructor(store: AccessStore, clock: Clock) {
    this.store = store;
    this.clock = clock;
  }

  /** Lessons of one module, in order. Out of scope → 404 (no existence leak). */
  async list(
    user: AuthUser,
    courseId: string,
    versionId: string,
    moduleId: string,
  ): Promise<VideoRecord[]> {
    const db = this.store.read;
    const { module } = await this.authorizeModule(
      db,
      user,
      courseId,
      versionId,
      moduleId,
      'module.view',
    );
    return db.listVideos([module.id]);
  }

  async get(user: AuthUser, videoId: string): Promise<VideoRecord> {
    const db = this.store.read;
    const video = await db.getVideo(videoId);
    if (!video) throw notFound();
    const version = await db.getVersionById(video.courseVersionId);
    if (!version) throw notFound();
    await this.authorizeModule(
      db,
      user,
      version.courseId,
      version.id,
      video.moduleId,
      'module.view',
    );
    return video;
  }

  async create(
    user: AuthUser,
    courseId: string,
    versionId: string,
    moduleId: string,
    input: CreateVideoInput,
    ctx: RequestContext,
  ): Promise<VideoRecord> {
    return this.store.transaction(async (tx) => {
      const course = await tx.lockCourse(courseId);
      if (!course) throw notFound();
      await this.authorizeEdit(tx, user, course, versionId, moduleId, ctx);
      const version = await tx.lockVersion(courseId, versionId);
      if (!version) throw notFound();
      if (version.status !== 'DRAFT') throw notEditable();
      const module = await tx.lockModule(version.id, moduleId);
      if (!module) throw notFound();

      const existing = await tx.listVideos([module.id]);
      const nextOrder = existing.reduce((max, v) => Math.max(max, v.sequenceOrder), 0) + 1;
      const video = await tx.insertVideo({
        courseVersionId: version.id,
        moduleId: module.id,
        title: input.title,
        description: input.description ?? null,
        sequenceOrder: nextOrder,
        durationSeconds: input.durationSeconds ?? null,
        storageKey: input.storageKey ?? null,
        requiredWatchPercent: input.requiredWatchPercent ?? 100,
        createdById: user.id,
      });
      await tx.audit({
        action: AccessAudit.VideoCreated,
        actorId: user.id,
        targetType: 'video',
        targetId: video.id,
        metadata: {
          courseId,
          versionId: version.id,
          moduleId: module.id,
          sequenceOrder: nextOrder,
        },
        requestId: ctx.requestId,
        ip: ctx.ip,
      });
      return video;
    });
  }

  async update(
    user: AuthUser,
    videoId: string,
    input: UpdateVideoInput,
    ctx: RequestContext,
  ): Promise<VideoRecord> {
    return this.store.transaction(async (tx) => {
      const { video, version } = await this.lockForEdit(tx, user, videoId, ctx);
      const change: VideoChange = {};
      if (input.title !== undefined) change.title = input.title;
      if (input.description !== undefined) change.description = input.description;
      if (input.durationSeconds !== undefined) {
        // SCRUM-61: the lesson must stay long enough for its sensitive segments.
        const last = (await tx.listSegments([video.id])).reduce(
          (max, g) => Math.max(max, g.endSeconds),
          0,
        );
        if (last > 0 && (input.durationSeconds === null || input.durationSeconds < last)) {
          throw new AccessError(
            409,
            'SEGMENTS_OUTSIDE_DURATION',
            `This lesson has sensitive segments up to ${last} seconds; change or remove them first.`,
          );
        }
        change.durationSeconds = input.durationSeconds;
      }
      if (input.storageKey !== undefined) change.storageKey = input.storageKey;
      if (input.requiredWatchPercent !== undefined) {
        change.requiredWatchPercent = input.requiredWatchPercent;
      }
      const fields = Object.keys(change);
      if (fields.length === 0) return video;
      const updated = await tx.updateVideo(video.id, change);
      await tx.audit({
        action: AccessAudit.VideoUpdated,
        actorId: user.id,
        targetType: 'video',
        targetId: video.id,
        metadata: { courseId: version.courseId, versionId: version.id, fields },
        requestId: ctx.requestId,
        ip: ctx.ip,
      });
      return updated;
    });
  }

  /** Removes a lesson from a draft version and closes the gap in the order. */
  async remove(user: AuthUser, videoId: string, ctx: RequestContext): Promise<void> {
    await this.store.transaction(async (tx) => {
      const { video, version } = await this.lockForEdit(tx, user, videoId, ctx);
      await tx.lockModule(version.id, video.moduleId);
      await tx.deleteVideo(video.id);
      const rest = await tx.listVideos([video.moduleId]);
      if (rest.some((v, i) => v.sequenceOrder !== i + 1)) {
        await tx.reorderVideos(
          video.moduleId,
          rest.map((v) => v.id),
        );
      }
      await tx.audit({
        action: AccessAudit.VideoDeleted,
        actorId: user.id,
        targetType: 'video',
        targetId: video.id,
        metadata: {
          courseId: version.courseId,
          versionId: version.id,
          moduleId: video.moduleId,
          title: video.title,
        },
        requestId: ctx.requestId,
        ip: ctx.ip,
      });
    });
  }

  /** New order for every lesson of the module: `videoIds` must list each of them exactly once. */
  async reorder(
    user: AuthUser,
    courseId: string,
    versionId: string,
    moduleId: string,
    videoIds: readonly string[],
    ctx: RequestContext,
  ): Promise<VideoRecord[]> {
    return this.store.transaction(async (tx) => {
      const course = await tx.lockCourse(courseId);
      if (!course) throw notFound();
      await this.authorizeEdit(tx, user, course, versionId, moduleId, ctx);
      const version = await tx.lockVersion(courseId, versionId);
      if (!version) throw notFound();
      if (version.status !== 'DRAFT') throw notEditable();
      const module = await tx.lockModule(version.id, moduleId);
      if (!module) throw notFound();

      const current = await tx.listVideos([module.id]);
      const known = new Set(current.map((v) => v.id));
      if (
        videoIds.length !== current.length ||
        new Set(videoIds).size !== videoIds.length ||
        videoIds.some((id) => !known.has(id))
      ) {
        throw new AccessError(
          422,
          'INVALID_ORDER',
          'List every lesson of the module exactly once, in the new order.',
        );
      }
      await tx.reorderVideos(module.id, videoIds);
      await tx.audit({
        action: AccessAudit.VideosReordered,
        actorId: user.id,
        targetType: 'module',
        targetId: module.id,
        metadata: { courseId, versionId: version.id, videoIds: [...videoIds] },
        requestId: ctx.requestId,
        ip: ctx.ip,
      });
      return tx.listVideos([module.id]);
    });
  }

  // ── helpers ──────────────────────────────────────────────────────────────────────────────

  private async authorizeModule(
    db: AccessReader,
    user: AuthUser,
    courseId: string,
    versionId: string,
    moduleId: string,
    action: CourseAction,
  ): Promise<{ course: CourseRecord; version: VersionRecord; module: ModuleRecord }> {
    const course = await db.getCourse(courseId);
    if (!course) throw notFound();
    const version = await db.getVersion(courseId, versionId);
    if (!version) throw notFound();
    const [module] = await db.getModules([moduleId]);
    if (!module || module.courseVersionId !== version.id) throw notFound();
    const actor = await loadActor(db, user, this.clock);
    const resource = await courseResource(db, course, user.id);
    enforce(authorizeCourse(actor, action, { ...resource, module }));
    return { course, version, module };
  }

  /** content.edit_videos on the module; a denied attempt is audited (best effort). */
  private async authorizeEdit(
    tx: AccessTx,
    user: AuthUser,
    course: CourseRecord,
    versionId: string,
    moduleId: string,
    ctx: RequestContext,
  ): Promise<void> {
    const [module] = await tx.getModules([moduleId]);
    if (!module || module.courseVersionId !== versionId) throw notFound();
    const actor = await loadActor(tx, user, this.clock);
    const resource = await courseResource(tx, course, user.id);
    const decision = authorizeCourse(actor, 'content.edit_videos', { ...resource, module });
    if (!decision.allowed) {
      await this.store.auditBestEffort({
        action: AccessAudit.AccessDenied,
        actorId: user.id,
        targetType: 'module',
        targetId: moduleId,
        metadata: { attempted: 'content.edit_videos', status: decision.status, role: user.role },
        requestId: ctx.requestId,
        ip: ctx.ip,
      });
    }
    enforce(decision);
  }

  private async lockForEdit(
    tx: AccessTx,
    user: AuthUser,
    videoId: string,
    ctx: RequestContext,
  ): Promise<{ video: VideoRecord; version: VersionRecord }> {
    const found = await tx.getVideo(videoId);
    if (!found) throw notFound();
    const version = await tx.getVersionById(found.courseVersionId);
    if (!version) throw notFound();
    const course = await tx.lockCourse(version.courseId);
    if (!course) throw notFound();
    await this.authorizeEdit(tx, user, course, version.id, found.moduleId, ctx);
    // Lock order everywhere: course → version → module/video, so edits and reorders of the
    // same version serialise on the version row and cannot deadlock.
    const locked = await tx.lockVersion(version.courseId, version.id);
    if (!locked) throw notFound();
    if (locked.status !== 'DRAFT') throw notEditable();
    const video = await tx.lockVideo(videoId);
    if (!video) throw notFound();
    return { video, version: locked };
  }
}
