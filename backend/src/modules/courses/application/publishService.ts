/**
 * SCRUM-58 — publishing a course version.
 *
 * POST /courses/{courseId}/versions/{versionId}/publish, policy `course.publish`: the owner,
 * whose effective entitlement includes publishing.
 *
 * Before publishing, the version must be ready (422 PUBLISH_BLOCKED, with every blocker listed
 * in `errors`): at least one module, every module has a lesson, every lesson has a video
 * reference and a duration, and every sensitive segment (SCRUM-61) is APPROVED.
 * Still to add once SCRUM-57 (content review, Januda) is merged: all delegated content APPROVED
 * — see `reviewBlockers`.
 *
 * Publishing, in one transaction (course → version lock order):
 *  - the DRAFT becomes PUBLISHED with published_at and content_hash (SHA-256 of the version's
 *    content, see `contentHash`); the database then freezes it (course_version_guard);
 *  - the previously published version becomes ARCHIVED (learners already on it keep it);
 *  - the course becomes PUBLISHED (an archived course cannot publish: policy denies);
 *  - audit `course_version.published`.
 */
import { createHash } from 'node:crypto';
import type { AuthUser, RequestContext } from '../../auth/application/ports.js';
import { AccessAudit, courseResource, loadActor } from '../../access/application/accessService.js';
import { AccessError, enforce, notFound } from '../../access/application/errors.js';
import type {
  AccessReader,
  AccessStore,
  Clock,
  CourseRecord,
  ModuleRecord,
  SegmentRecord,
  VersionRecord,
  VideoRecord,
} from '../../access/application/ports.js';
import { authorizeCourse } from '../../access/domain/policies.js';

export interface PublishBlocker {
  /** What the blocker is about, e.g. `module:<id>`, `video:<id>`, `segment:<id>`, `version`. */
  path: string;
  /** Stable reason for the frontend. */
  code:
    'NO_MODULES' | 'EMPTY_MODULE' | 'VIDEO_MISSING' | 'DURATION_MISSING' | 'SEGMENT_NOT_APPROVED';
  message: string;
}

export interface PublishCheck {
  ready: boolean;
  blockers: PublishBlocker[];
}

export interface PublishResult extends VersionRecord {
  /** The version that was published before and is now ARCHIVED, if any. */
  archivedVersionId: string | null;
}

interface Content {
  version: VersionRecord;
  modules: ModuleRecord[];
  videos: VideoRecord[];
  segments: SegmentRecord[];
}

export class PublishService {
  private readonly store: AccessStore;
  private readonly clock: Clock;

  constructor(store: AccessStore, clock: Clock) {
    this.store = store;
    this.clock = clock;
  }

  /** "Review & Publish" step: what would block publishing now. Owner only. */
  async check(user: AuthUser, courseId: string, versionId: string): Promise<PublishCheck> {
    const db = this.store.read;
    const course = await db.getCourse(courseId);
    if (!course) throw notFound();
    const actor = await loadActor(db, user, this.clock);
    const resource = await courseResource(db, course, user.id);
    const decision = authorizeCourse(actor, 'course.view', resource);
    enforce(decision);
    if (decision.relation !== 'OWNER') {
      throw new AccessError(403, 'FORBIDDEN', 'Only the course owner can publish.');
    }
    const version = await db.getVersion(courseId, versionId);
    if (!version) throw notFound();
    const blockers = blockersOf(await loadContent(db, version));
    return { ready: blockers.length === 0, blockers };
  }

  async publish(
    user: AuthUser,
    courseId: string,
    versionId: string,
    ctx: RequestContext,
  ): Promise<PublishResult> {
    return this.store.transaction(async (tx) => {
      const course = await tx.lockCourseForUpdate(courseId);
      if (!course) throw notFound();
      await this.authorizePublish(tx, user, course, ctx);
      const version = await tx.lockVersion(courseId, versionId);
      if (!version) throw notFound();
      if (version.status !== 'DRAFT') {
        throw new AccessError(
          409,
          'VERSION_NOT_EDITABLE',
          `Version ${version.versionNumber} is ${version.status}; only a draft can be published.`,
        );
      }
      const content = await loadContent(tx, version);
      const blockers = blockersOf(content);
      if (blockers.length > 0) {
        throw new AccessError(
          422,
          'PUBLISH_BLOCKED',
          `This version cannot be published yet (${blockers.length} problem${
            blockers.length === 1 ? '' : 's'
          }).`,
          blockers.map((b) => ({ path: b.path, message: `${b.code}: ${b.message}` })),
        );
      }

      const now = this.clock.now();
      const hash = contentHash(course, content);
      const previous = (await tx.listVersions(course.id)).find((v) => v.status === 'PUBLISHED');
      if (previous) await tx.updateVersionStatus(previous.id, { status: 'ARCHIVED' });
      const published = await tx.updateVersionStatus(version.id, {
        status: 'PUBLISHED',
        publishedAt: now,
        contentHash: hash,
      });
      if (course.status === 'DRAFT') await tx.updateCourse(course.id, { status: 'PUBLISHED' });

      await tx.audit({
        action: AccessAudit.VersionPublished,
        actorId: user.id,
        targetType: 'course_version',
        targetId: version.id,
        metadata: {
          courseId: course.id,
          versionNumber: version.versionNumber,
          contentHash: hash,
          archivedVersionId: previous?.id ?? null,
          modules: content.modules.length,
          videos: content.videos.length,
          segments: content.segments.length,
        },
        requestId: ctx.requestId,
        ip: ctx.ip,
      });
      return { ...published, archivedVersionId: previous?.id ?? null };
    });
  }

  /** course.publish; a denied attempt is audited (best effort). */
  private async authorizePublish(
    tx: AccessReader,
    user: AuthUser,
    course: CourseRecord,
    ctx: RequestContext,
  ): Promise<void> {
    const actor = await loadActor(tx, user, this.clock);
    const resource = await courseResource(tx, course, user.id);
    const decision = authorizeCourse(actor, 'course.publish', resource);
    if (!decision.allowed) {
      await this.store.auditBestEffort({
        action: AccessAudit.AccessDenied,
        actorId: user.id,
        targetType: 'course',
        targetId: course.id,
        metadata: { attempted: 'course.publish', status: decision.status, role: user.role },
        requestId: ctx.requestId,
        ip: ctx.ip,
      });
    }
    enforce(decision);
  }
}

async function loadContent(db: AccessReader, version: VersionRecord): Promise<Content> {
  const modules = await db.listModules(version.id);
  const videos = await db.listVideos(modules.map((m) => m.id));
  const segments = await db.listSegments(videos.map((v) => v.id));
  return { version, modules, videos, segments };
}

function blockersOf({ modules, videos, segments }: Content): PublishBlocker[] {
  const blockers: PublishBlocker[] = [];
  if (modules.length === 0) {
    blockers.push({ path: 'version', code: 'NO_MODULES', message: 'Add at least one module.' });
  }
  for (const m of modules) {
    const lessons = videos.filter((v) => v.moduleId === m.id);
    if (lessons.length === 0) {
      blockers.push({
        path: `module:${m.id}`,
        code: 'EMPTY_MODULE',
        message: `Module "${m.title}" has no lessons.`,
      });
    }
    for (const v of lessons) {
      if (v.storageKey === null) {
        blockers.push({
          path: `video:${v.id}`,
          code: 'VIDEO_MISSING',
          message: `Lesson "${v.title}" has no video.`,
        });
      }
      if (v.durationSeconds === null) {
        blockers.push({
          path: `video:${v.id}`,
          code: 'DURATION_MISSING',
          message: `Lesson "${v.title}" has no duration.`,
        });
      }
    }
  }
  for (const g of segments) {
    if (g.status !== 'APPROVED') {
      const lesson = videos.find((v) => v.id === g.videoId);
      blockers.push({
        path: `segment:${g.id}`,
        code: 'SEGMENT_NOT_APPROVED',
        message: `Sensitive segment ${g.startSeconds}–${g.endSeconds} s in "${
          lesson?.title ?? 'a lesson'
        }" is ${g.status}; the Teacher must approve it.`,
      });
    }
  }
  return [...blockers, ...reviewBlockers()];
}

/**
 * SCRUM-57 (content review) is a separate item, not merged yet. When it is, add its check here:
 * every delegated content item of the version must be APPROVED.
 */
function reviewBlockers(): PublishBlocker[] {
  return [];
}

/**
 * SHA-256 of the version's learner-facing content, in a fixed order and shape, so the same
 * content always gives the same hash: course, version, modules in order, lessons in order and
 * the approved segments. Record ids are included: a certificate refers to these exact rows.
 */
export function contentHash(course: CourseRecord, content: Content): string {
  const doc = {
    course: { id: course.id, code: course.courseCode },
    version: {
      id: content.version.id,
      number: content.version.versionNumber,
      title: content.version.title,
      description: content.version.description,
    },
    modules: [...content.modules]
      .sort((a, b) => a.sequenceOrder - b.sequenceOrder)
      .map((m) => ({
        id: m.id,
        order: m.sequenceOrder,
        title: m.title,
        description: m.description,
        lessons: content.videos
          .filter((v) => v.moduleId === m.id)
          .sort((a, b) => a.sequenceOrder - b.sequenceOrder)
          .map((v) => ({
            id: v.id,
            order: v.sequenceOrder,
            title: v.title,
            description: v.description,
            durationSeconds: v.durationSeconds,
            storageKey: v.storageKey,
            requiredWatchPercent: v.requiredWatchPercent,
            segments: content.segments
              .filter((g) => g.videoId === v.id && g.status === 'APPROVED')
              .sort((a, b) => a.startSeconds - b.startSeconds)
              .map((g) => ({
                id: g.id,
                start: g.startSeconds,
                end: g.endSeconds,
                warning: g.warningText,
              })),
          })),
      })),
  };
  return createHash('sha256').update(JSON.stringify(doc)).digest('hex');
}
