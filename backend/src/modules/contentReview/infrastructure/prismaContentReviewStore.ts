import type { Prisma, PrismaClient } from '../../../generated/prisma/client.js';
import type { DbClient } from '../../../shared/infrastructure/database/prisma.js';
import type { AuditInput } from '../../access/application/ports.js';
import {
  accessTxFor,
  type PrismaAccessStore,
} from '../../access/infrastructure/prismaAccessStore.js';
import type {
  ContentReviewStore,
  ContentReviewTx,
  ReviewEventRecord,
  ReviewItemRecord,
  ReviewListQuery,
  VideoReviewRecord,
} from '../application/ports.js';

const toReview = (r: VideoReviewRecord): VideoReviewRecord => ({
  videoId: r.videoId,
  courseVersionId: r.courseVersionId,
  state: r.state,
  revision: r.revision,
  submittedRevision: r.submittedRevision,
  approvedRevision: r.approvedRevision,
  submittedById: r.submittedById,
  submittedAt: r.submittedAt,
  updatedAt: r.updatedAt,
});

const toEvent = (e: ReviewEventRecord): ReviewEventRecord => ({
  id: e.id,
  videoId: e.videoId,
  courseId: e.courseId,
  courseVersionId: e.courseVersionId,
  revision: e.revision,
  action: e.action,
  actorId: e.actorId,
  comment: e.comment,
  createdAt: e.createdAt,
});

const withVideo = {
  video: { select: { id: true, title: true, moduleId: true, sequenceOrder: true } },
} as const;

type ItemRow = VideoReviewRecord & {
  video: { id: string; title: string; moduleId: string; sequenceOrder: number };
};
const toItem = (r: ItemRow): ReviewItemRecord => ({ ...toReview(r), video: { ...r.video } });

/**
 * PostgreSQL adapter for content review. Scope filters are part of every query (reviews of the
 * given versions, the user's own submissions); row locks serialise concurrent changes and the
 * schema's triggers (video_review_guard, video_review_on_edit) are the final guarantee.
 */
function contentReviewTx(db: DbClient): ContentReviewTx {
  const access = accessTxFor(db as Prisma.TransactionClient);
  const list = (where: Prisma.VideoReviewWhereInput, q: ReviewListQuery) =>
    db.videoReview.findMany({
      where: {
        ...where,
        state: { in: [...q.states] },
        ...(q.cursor ? { videoId: { lt: q.cursor } } : {}),
      },
      include: withVideo,
      orderBy: { videoId: 'desc' },
      take: q.limit,
    });

  return {
    ...access,

    async getVideoReview(videoId) {
      const r = await db.videoReview.findUnique({ where: { videoId } });
      return r ? toReview(r) : null;
    },
    async listVersionReviews(versionIds) {
      if (versionIds.length === 0) return [];
      const rows = await db.videoReview.findMany({
        where: { courseVersionId: { in: [...versionIds] } },
      });
      return rows.map(toReview);
    },
    async listReviewItems(versionIds, q) {
      if (versionIds.length === 0) return [];
      return (await list({ courseVersionId: { in: [...versionIds] } }, q)).map(toItem);
    },
    async listSubmissions(userId, versionIds, q) {
      if (versionIds.length === 0) return [];
      return (
        await list({ submittedById: userId, courseVersionId: { in: [...versionIds] } }, q)
      ).map(toItem);
    },
    async listReviewEvents(videoId) {
      const rows = await db.contentReviewEvent.findMany({
        where: { videoId },
        orderBy: { id: 'asc' },
      });
      return rows.map(toEvent);
    },
    async latestReviewEvents(videoIds) {
      if (videoIds.length === 0) return new Map();
      const rows = await db.contentReviewEvent.findMany({
        where: { videoId: { in: [...videoIds] } },
        orderBy: { id: 'desc' },
        distinct: ['videoId'],
      });
      return new Map(rows.map((e) => [e.videoId, toEvent(e)]));
    },

    // ── locks ──
    async lockActivePermissionForShare(courseId, creatorId) {
      await db.$queryRaw`
        SELECT id FROM "course_creator_permission"
        WHERE course_id = ${courseId}::uuid AND creator_id = ${creatorId}::uuid
          AND revoked_at IS NULL
        FOR SHARE`;
      return access.getActivePermission(courseId, creatorId);
    },
    async lockVideoReview(videoId) {
      await db.$queryRaw`SELECT video_id FROM "video_review" WHERE video_id = ${videoId}::uuid FOR UPDATE`;
      return this.getVideoReview(videoId);
    },

    // ── writes ──
    async saveVideoReview(videoId, change) {
      return toReview(
        await db.videoReview.update({
          where: { videoId },
          data: { ...change, updatedAt: new Date() },
        }),
      );
    },
    async insertReviewEvent(data) {
      return toEvent(await db.contentReviewEvent.create({ data }));
    },
  };
}

export class PrismaContentReviewStore implements ContentReviewStore {
  private readonly prisma: () => PrismaClient;
  private readonly access: PrismaAccessStore;

  constructor(prisma: () => PrismaClient, access: PrismaAccessStore) {
    this.prisma = prisma;
    this.access = access;
  }

  get read() {
    return contentReviewTx(this.prisma());
  }

  transaction<T>(fn: (tx: ContentReviewTx) => Promise<T>): Promise<T> {
    return this.prisma().$transaction((tx) => fn(contentReviewTx(tx)));
  }

  auditBestEffort(event: AuditInput): Promise<void> {
    return this.access.auditBestEffort(event);
  }
}
