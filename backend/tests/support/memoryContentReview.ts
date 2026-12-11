import type {
  AccessTx,
  AuditInput,
  VideoRecord,
} from '../../src/modules/access/application/ports.js';
import type {
  ContentReviewStore,
  ContentReviewTx,
  ReviewEventRecord,
  ReviewItemRecord,
  ReviewListQuery,
  VideoReviewRecord,
} from '../../src/modules/contentReview/application/ports.js';
import { ConstraintViolation, type MemoryAccess } from './memoryAccess.js';

interface Stored {
  review: VideoReviewRecord;
  fingerprint: string;
}

let seq = 0;
const nextId = () => {
  seq += 1;
  return `${String(seq).padStart(8, '0')}-c0de-7000-8000-${String(seq).padStart(12, '0')}`;
};

const fingerprint = (v: VideoRecord) =>
  JSON.stringify([v.title, v.description, v.durationSeconds, v.storageKey, v.requiredWatchPercent]);

/**
 * MOCK ContentReviewStore over MemoryAccess. It emulates the PostgreSQL triggers lazily: a
 * review row appears with each video (video_review_init) and a content change of the video
 * bumps the revision and returns it to DRAFT (video_review_on_edit) the next time reviews are
 * read. It cannot refuse an edit while SUBMITTED (the database does; see tests/db).
 * Transitions are checked like video_review_guard. A failed transaction restores both stores.
 */
export class MemoryContentReview implements ContentReviewStore {
  reviews = new Map<string, Stored>();
  events: ReviewEventRecord[] = [];
  readonly access: MemoryAccess;

  constructor(access: MemoryAccess) {
    this.access = access;
    // Like the database triggers, react right after every committed change of the access store
    // (video created, edited or deleted), not only when reviews are read.
    const commit = access.transaction.bind(access);
    access.transaction = async <T>(fn: Parameters<MemoryAccess['transaction']>[0]) => {
      const result = (await commit(fn)) as T;
      this.sync();
      return result;
    };
  }

  /** Emulates video_review_init / video_review_on_edit and the cascade on video delete. */
  private sync() {
    const videos = this.access.state.videos;
    for (const v of videos) {
      const s = this.reviews.get(v.id);
      if (!s) {
        this.reviews.set(v.id, {
          fingerprint: fingerprint(v),
          review: {
            videoId: v.id,
            courseVersionId: v.courseVersionId,
            state: 'DRAFT',
            revision: 1,
            submittedRevision: null,
            approvedRevision: null,
            submittedById: null,
            submittedAt: null,
            updatedAt: new Date(),
          },
        });
      } else if (s.fingerprint !== fingerprint(v)) {
        s.fingerprint = fingerprint(v);
        s.review = {
          ...s.review,
          revision: s.review.revision + 1,
          state: 'DRAFT',
          approvedRevision: null,
          updatedAt: new Date(),
        };
      }
    }
    for (const id of [...this.reviews.keys()]) {
      if (!videos.some((v) => v.id === id)) this.reviews.delete(id);
    }
  }

  private wrap(atx: AccessTx): ContentReviewTx {
    const self = {
      sync: () => this.sync(),
      reviews: () => this.reviews,
      events: () => this.events,
      videos: () => this.access.state.videos,
      versions: () => this.access.state.versions,
    };
    const items = (filter: (r: VideoReviewRecord) => boolean, q: ReviewListQuery) => {
      self.sync();
      return [...self.reviews().values()]
        .map((s) => s.review)
        .filter((r) => filter(r) && q.states.includes(r.state))
        .sort((a, b) => b.videoId.localeCompare(a.videoId))
        .filter((r) => !q.cursor || r.videoId < q.cursor)
        .slice(0, q.limit)
        .map((r): ReviewItemRecord => {
          const v = self.videos().find((x) => x.id === r.videoId)!;
          return structuredClone({
            ...r,
            video: {
              id: v.id,
              title: v.title,
              moduleId: v.moduleId,
              sequenceOrder: v.sequenceOrder,
            },
          });
        });
    };
    return {
      ...atx,
      async getVideoReview(videoId) {
        self.sync();
        const s = self.reviews().get(videoId);
        return s ? structuredClone(s.review) : null;
      },
      async listVersionReviews(versionIds) {
        self.sync();
        return [...self.reviews().values()]
          .map((s) => structuredClone(s.review))
          .filter((r) => versionIds.includes(r.courseVersionId));
      },
      async listReviewItems(versionIds, q) {
        return items((r) => versionIds.includes(r.courseVersionId), q);
      },
      async listSubmissions(userId, versionIds, q) {
        return items(
          (r) => r.submittedById === userId && versionIds.includes(r.courseVersionId),
          q,
        );
      },
      async listReviewEvents(videoId) {
        return structuredClone(self.events().filter((e) => e.videoId === videoId));
      },
      async latestReviewEvents(videoIds) {
        const out = new Map<string, ReviewEventRecord>();
        for (const e of self.events()) if (videoIds.includes(e.videoId)) out.set(e.videoId, e);
        return new Map(structuredClone([...out.entries()]));
      },
      async lockActivePermissionForShare(courseId, creatorId) {
        return atx.getActivePermission(courseId, creatorId);
      },
      async lockVideoReview(videoId) {
        self.sync();
        const s = self.reviews().get(videoId);
        return s ? structuredClone(s.review) : null;
      },
      async saveVideoReview(videoId, change) {
        const s = self.reviews().get(videoId);
        if (!s) throw new ConstraintViolation('video_review not found');
        const version = self.versions().find((v) => v.id === s.review.courseVersionId);
        if (version?.status !== 'DRAFT')
          throw new ConstraintViolation('video_review_guard version');
        const from = s.review.state;
        const to = change.state;
        const valid =
          from === to ||
          (from === 'DRAFT' && (to === 'SUBMITTED' || to === 'APPROVED')) ||
          (from === 'SUBMITTED' && (to === 'APPROVED' || to === 'CHANGES_REQUESTED'));
        if (!valid) throw new ConstraintViolation(`video_review_guard ${from} -> ${to}`);
        const next = { ...s.review, ...change, updatedAt: new Date() };
        if ((next.state === 'APPROVED') !== (next.approvedRevision !== null)) {
          throw new ConstraintViolation('video_review_approved_chk');
        }
        s.review = next;
        return structuredClone(next);
      },
      async insertReviewEvent(data) {
        if (data.action === 'CHANGES_REQUESTED' && !data.comment) {
          throw new ConstraintViolation('content_review_event_comment_chk');
        }
        const row: ReviewEventRecord = { id: nextId(), ...data, createdAt: new Date() };
        self.events().push(row);
        return structuredClone(row);
      },
    };
  }

  get read(): ContentReviewTx {
    return this.wrap(this.access.read);
  }

  async transaction<T>(fn: (tx: ContentReviewTx) => Promise<T>): Promise<T> {
    const snapshot = structuredClone({ reviews: [...this.reviews.entries()], events: this.events });
    try {
      return await this.access.transaction((atx) => fn(this.wrap(atx)));
    } catch (err) {
      this.reviews = new Map(snapshot.reviews);
      this.events = snapshot.events;
      throw err;
    }
  }

  auditBestEffort(event: AuditInput): Promise<void> {
    return this.access.auditBestEffort(event);
  }
}
