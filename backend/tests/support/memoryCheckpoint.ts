import type { AccessTx, AuditInput } from '../../src/modules/access/application/ports.js';
import type {
  CheckpointQuestion,
  CheckpointRecord,
  CheckpointStore,
  CheckpointTx,
} from '../../src/modules/checkpoints/application/ports.js';
import { ConstraintViolation, type MemoryAccess } from './memoryAccess.js';
import type { MemoryQuestionBank } from './memoryQuestionBank.js';

let seq = 0;
const nextId = () => {
  seq += 1;
  return `${String(seq).padStart(8, '0')}-6c1d-7000-8000-${String(seq).padStart(12, '0')}`;
};

/**
 * MOCK CheckpointStore over MemoryAccess and MemoryQuestionBank with the invariants of the
 * PostgreSQL schema (checkpoint_guard and the CHECK/unique constraints of video_checkpoint).
 */
export class MemoryCheckpoint implements CheckpointStore {
  checkpoints: CheckpointRecord[] = [];
  readonly access: MemoryAccess;
  readonly banks: MemoryQuestionBank;

  constructor(access: MemoryAccess, banks: MemoryQuestionBank) {
    this.access = access;
    this.banks = banks;
  }

  private wrap(atx: AccessTx): CheckpointTx {
    // Arrow functions keep `this`; the object-literal methods below rebind it.
    const access = () => this.access.state;
    const bankState = () => this.banks.state;
    const rows = () => this.checkpoints;
    const setRows = (next: CheckpointRecord[]) => {
      this.checkpoints = next;
    };
    const question = (id: string): CheckpointQuestion | null => {
      const q = bankState().questions.find((x) => x.id === id);
      if (!q) return null;
      const rev = q.revisions.find((r) => r.number === q.currentRevision)!;
      const bank = bankState().banks.find((b) => b.id === q.bankId);
      return structuredClone({
        id: q.id,
        courseId: q.courseId,
        revision: q.currentRevision,
        retired: q.retiredAt !== null,
        bankArchived: !!bank?.archivedAt,
        content: rev.content,
      });
    };
    /** checkpoint_guard + video_checkpoint_times_chk + the unique (video, timestamp). */
    const check = (c: CheckpointRecord, questionChanged: boolean) => {
      if (c.replayFromSeconds < 0 || c.replayFromSeconds >= c.timestampSeconds) {
        throw new ConstraintViolation('video_checkpoint_times_chk');
      }
      const video = access().videos.find((v) => v.id === c.videoId);
      const version = access().versions.find((v) => v.id === video?.courseVersionId);
      if (version?.status !== 'DRAFT') throw new ConstraintViolation('checkpoint_guard');
      if (video?.durationSeconds == null || c.timestampSeconds > video.durationSeconds) {
        throw new ConstraintViolation('checkpoint_guard');
      }
      if (questionChanged) {
        const q = question(c.questionId);
        if (!q || q.courseId !== version.courseId || q.retired || q.bankArchived) {
          throw new ConstraintViolation('checkpoint_guard');
        }
      }
      if (
        rows().some(
          (o) =>
            o.id !== c.id && o.videoId === c.videoId && o.timestampSeconds === c.timestampSeconds,
        )
      ) {
        throw new ConstraintViolation('video_checkpoint_video_id_timestamp_seconds_key');
      }
    };
    const exists = (videoId: string) => access().videos.some((v) => v.id === videoId);
    return {
      ...atx,
      async listCheckpoints(videoIds) {
        return structuredClone(
          rows()
            .filter((c) => videoIds.includes(c.videoId) && exists(c.videoId))
            .sort(
              (a, b) =>
                a.videoId.localeCompare(b.videoId) || a.timestampSeconds - b.timestampSeconds,
            ),
        );
      },
      async getCheckpoint(id) {
        const c = rows().find((x) => x.id === id && exists(x.videoId));
        return c ? structuredClone(c) : null;
      },
      async findCourseQuestions(courseId, ids) {
        return ids
          .map(question)
          .filter((q): q is CheckpointQuestion => q !== null && q.courseId === courseId);
      },
      async lockCheckpoint(id) {
        const c = rows().find((x) => x.id === id && exists(x.videoId));
        return c ? structuredClone(c) : null;
      },
      async insertCheckpoint(data) {
        const now = new Date();
        const row: CheckpointRecord = { id: nextId(), ...data, createdAt: now, updatedAt: now };
        check(row, true);
        setRows([...rows(), row]);
        return structuredClone(row);
      },
      async updateCheckpoint(id, change) {
        const old = rows().find((x) => x.id === id);
        if (!old) throw new ConstraintViolation('video_checkpoint_not_found');
        const next = { ...old, ...change, updatedAt: new Date() };
        check(next, next.questionId !== old.questionId);
        setRows(rows().map((x) => (x.id === id ? next : x)));
        return structuredClone(next);
      },
      async deleteCheckpoint(id) {
        const old = rows().find((x) => x.id === id);
        if (!old) return;
        const video = access().videos.find((v) => v.id === old.videoId);
        const version = access().versions.find((v) => v.id === video?.courseVersionId);
        if (version && version.status !== 'DRAFT')
          throw new ConstraintViolation('checkpoint_guard');
        setRows(rows().filter((x) => x.id !== id));
      },
    };
  }

  get read(): CheckpointTx {
    return this.wrap(this.access.read);
  }

  async transaction<T>(fn: (tx: CheckpointTx) => Promise<T>): Promise<T> {
    const snapshot = structuredClone(this.checkpoints);
    try {
      return await this.access.transaction((atx) => fn(this.wrap(atx)));
    } catch (err) {
      this.checkpoints = snapshot;
      throw err;
    }
  }

  auditBestEffort(event: AuditInput): Promise<void> {
    return this.access.auditBestEffort(event);
  }
}
