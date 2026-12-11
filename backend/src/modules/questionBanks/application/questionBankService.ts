/**
 * Reusable question bank use cases (SCRUM-18). A bank belongs to one course; its questions
 * keep a stable id and append-only revisions, so published course versions can pin the exact
 * content they used. Nothing is deleted: banks are archived and questions retired.
 *
 * Who (policies.ts): reading uses 'question_bank.view', changing uses 'content.edit_quizzes'
 * at course level — the course owner with a course-creation entitlement, or a delegated
 * Course Creator whose ENTIRE_COURSE grant includes "edit quizzes". Everyone else gets 404
 * (not in scope) or 403 (in scope, not allowed).
 *
 * Every change runs in one transaction that locks the course, the actor's and the owner's
 * user rows and the actor's grant (FOR SHARE), re-checks the policy on what it locked, makes
 * the change and writes its audit event — the same pattern as the F-01 fix, so a concurrent
 * role change or revoke can never let a stale permission through.
 */
import { randomUUID } from 'node:crypto';
import {
  AccessAudit,
  courseResource,
  loadActor,
  summary,
  type UserSummary,
} from '../../access/application/accessService.js';
import { AccessError, enforce, notFound } from '../../access/application/errors.js';
import type { Clock, CourseRecord } from '../../access/application/ports.js';
import { authorizeCourse, type CourseResource } from '../../access/domain/policies.js';
import { AuditAction } from '../../audit/domain/auditActions.js';
import type { AuthUser, RequestContext } from '../../auth/application/ports.js';
import {
  buildQuestionContent,
  validateQuestionContent,
  type QuestionInput,
  type QuestionOption,
} from '../domain/question.js';
import type {
  BankListQuery,
  BankStats,
  QuestionBankReader,
  QuestionBankRecord,
  QuestionBankStore,
  QuestionBankTx,
  QuestionListQuery,
  QuestionRecord,
} from './ports.js';

// ── Views (staff only: they contain answer keys) ───────────────────────────────────────────

export interface QuestionBankView {
  id: string;
  courseId: string;
  name: string;
  description: string | null;
  status: 'ACTIVE' | 'ARCHIVED';
  questionCount: number;
  createdBy: UserSummary | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface QuestionBankDetailView extends QuestionBankView {
  stats: BankStats;
  /** True while the bank is active and the caller may change it. */
  editable: boolean;
}

export interface QuestionView {
  id: string;
  bankId: string;
  courseId: string;
  revision: number;
  status: 'ACTIVE' | 'RETIRED';
  type: QuestionRecord['content']['type'];
  prompt: string;
  topic: string | null;
  difficulty: QuestionRecord['content']['difficulty'];
  explanation: string | null;
  options: QuestionOption[];
  createdBy: UserSummary | null;
  revisedBy: UserSummary | null;
  retiredAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface BankInput {
  name: string;
  description?: string | null | undefined;
}

export interface BankChange {
  name?: string | undefined;
  description?: string | null | undefined;
}

export const QuestionBankAudit = {
  BankCreated: AuditAction.QuestionBankCreated,
  BankUpdated: AuditAction.QuestionBankUpdated,
  BankArchived: AuditAction.QuestionBankArchived,
  QuestionCreated: AuditAction.QuestionCreated,
  QuestionRevised: AuditAction.QuestionRevised,
  QuestionRetired: AuditAction.QuestionRetired,
} as const;

const ctxAudit = (ctx: RequestContext) => ({ requestId: ctx.requestId, ip: ctx.ip });

const bankArchived = () =>
  new AccessError(409, 'BANK_ARCHIVED', 'This question bank is archived and read-only.');

export class QuestionBankService {
  private readonly store: QuestionBankStore;
  private readonly clock: Clock;
  private readonly newId: () => string;

  constructor(store: QuestionBankStore, clock: Clock, newId: () => string = randomUUID) {
    this.store = store;
    this.clock = clock;
    this.newId = newId;
  }

  // ── Authorization ────────────────────────────────────────────────────────────────────────

  /** Read access: the course must exist and be in the caller's scope (404 otherwise). */
  private async viewAccess(user: AuthUser, courseId: string) {
    const db = this.store.read;
    const course = await db.getCourse(courseId);
    if (!course) throw notFound();
    const actor = await loadActor(db, user, this.clock);
    const resource = await courseResource(db, course, user.id);
    enforce(authorizeCourse(actor, 'question_bank.view', resource));
    return {
      db,
      course,
      canEdit: authorizeCourse(actor, 'content.edit_quizzes', resource).allowed,
    };
  }

  /**
   * Write access inside the transaction, on locked rows (see the module comment). A refused
   * attempt is recorded as 'authz.denied' on a separate connection (best effort).
   */
  private async editAccess(
    tx: QuestionBankTx,
    user: AuthUser,
    courseId: string,
    attempted: string,
    ctx: RequestContext,
  ): Promise<CourseRecord> {
    const course = await tx.lockCourse(courseId);
    if (!course) throw notFound();
    const locked = new Map(
      (await tx.lockUsersForShare([user.id, course.ownerId])).map((u) => [u.id, u]),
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
      delegation: await tx.lockActivePermissionForShare(course.id, user.id),
    };
    const decision = authorizeCourse(actor, 'content.edit_quizzes', resource);
    if (!decision.allowed) {
      await this.store.auditBestEffort({
        action: AccessAudit.AccessDenied,
        actorId: user.id,
        targetType: 'course',
        targetId: courseId,
        metadata: { attempted, status: decision.status, role: current.role },
        ...ctxAudit(ctx),
      });
    }
    enforce(decision);
    return course;
  }

  // ── Banks ────────────────────────────────────────────────────────────────────────────────

  async listBanks(user: AuthUser, courseId: string, query: BankListQuery) {
    const { db } = await this.viewAccess(user, courseId);
    const rows = await db.listBanks(courseId, { ...query, limit: query.limit + 1 });
    const page = rows.slice(0, query.limit);
    return {
      data: await this.bankViews(db, page),
      page: {
        nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
        limit: query.limit,
      },
    };
  }

  async getBank(user: AuthUser, courseId: string, bankId: string): Promise<QuestionBankDetailView> {
    const { db, canEdit } = await this.viewAccess(user, courseId);
    const bank = await db.getBank(courseId, bankId);
    if (!bank) throw notFound();
    const [view] = await this.bankViews(db, [bank]);
    return {
      ...view!,
      stats: await db.bankStats(bank.id),
      editable: canEdit && bank.archivedAt === null,
    };
  }

  async createBank(
    user: AuthUser,
    courseId: string,
    input: BankInput,
    ctx: RequestContext,
  ): Promise<QuestionBankView> {
    const name = input.name.trim();
    const bank = await this.store.transaction(async (tx) => {
      await this.editAccess(tx, user, courseId, 'question_bank.create', ctx);
      if (await tx.activeBankNameTaken(courseId, name)) throw nameTaken();
      const created = await tx.insertBank({
        courseId,
        name,
        description: blankToNull(input.description),
        createdById: user.id,
      });
      await tx.audit({
        action: QuestionBankAudit.BankCreated,
        actorId: user.id,
        targetType: 'question_bank',
        targetId: created.id,
        metadata: { courseId, name },
        ...ctxAudit(ctx),
      });
      return created;
    });
    return (await this.bankViews(this.store.read, [bank]))[0]!;
  }

  async updateBank(
    user: AuthUser,
    courseId: string,
    bankId: string,
    input: BankChange,
    ctx: RequestContext,
  ): Promise<QuestionBankView> {
    const bank = await this.store.transaction(async (tx) => {
      await this.editAccess(tx, user, courseId, 'question_bank.update', ctx);
      const current = await tx.lockBank(courseId, bankId, 'update');
      if (!current) throw notFound();
      if (current.archivedAt) throw bankArchived();
      const change: { name?: string; description?: string | null } = {};
      if (input.name !== undefined) change.name = input.name.trim();
      if (input.description !== undefined) change.description = blankToNull(input.description);
      if (change.name !== undefined && change.name.toLowerCase() !== current.name.toLowerCase()) {
        if (await tx.activeBankNameTaken(courseId, change.name, current.id)) throw nameTaken();
      }
      const updated = await tx.updateBank(current.id, change);
      await tx.audit({
        action: QuestionBankAudit.BankUpdated,
        actorId: user.id,
        targetType: 'question_bank',
        targetId: current.id,
        metadata: { courseId, changed: Object.keys(change), previousName: current.name },
        ...ctxAudit(ctx),
      });
      return updated;
    });
    return (await this.bankViews(this.store.read, [bank]))[0]!;
  }

  /** One-way: the bank becomes read-only; its questions stay readable for published versions. */
  async archiveBank(
    user: AuthUser,
    courseId: string,
    bankId: string,
    ctx: RequestContext,
  ): Promise<QuestionBankView> {
    const bank = await this.store.transaction(async (tx) => {
      await this.editAccess(tx, user, courseId, 'question_bank.archive', ctx);
      const current = await tx.lockBank(courseId, bankId, 'update');
      if (!current) throw notFound();
      if (current.archivedAt) throw bankArchived();
      const archived = await tx.archiveBank(current.id, {
        archivedAt: this.clock.now(),
        archivedById: user.id,
      });
      await tx.audit({
        action: QuestionBankAudit.BankArchived,
        actorId: user.id,
        targetType: 'question_bank',
        targetId: current.id,
        metadata: { courseId, name: current.name },
        ...ctxAudit(ctx),
      });
      return archived;
    });
    return (await this.bankViews(this.store.read, [bank]))[0]!;
  }

  // ── Questions ────────────────────────────────────────────────────────────────────────────

  async listQuestions(user: AuthUser, courseId: string, bankId: string, query: QuestionListQuery) {
    const { db } = await this.viewAccess(user, courseId);
    const bank = await db.getBank(courseId, bankId);
    if (!bank) throw notFound();
    const rows = await db.listQuestions(bank.id, { ...query, limit: query.limit + 1 });
    const page = rows.slice(0, query.limit);
    return {
      data: await this.questionViews(db, page),
      page: {
        nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
        limit: query.limit,
      },
    };
  }

  async getQuestion(
    user: AuthUser,
    courseId: string,
    bankId: string,
    questionId: string,
  ): Promise<QuestionView> {
    const { db } = await this.viewAccess(user, courseId);
    const bank = await db.getBank(courseId, bankId);
    if (!bank) throw notFound();
    const question = await db.getQuestion(bank.id, questionId);
    if (!question) throw notFound();
    return (await this.questionViews(db, [question]))[0]!;
  }

  async createQuestion(
    user: AuthUser,
    courseId: string,
    bankId: string,
    input: QuestionInput,
    ctx: RequestContext,
  ): Promise<QuestionView> {
    const content = this.content(input);
    const question = await this.store.transaction(async (tx) => {
      await this.editAccess(tx, user, courseId, 'question.create', ctx);
      const bank = await tx.lockBank(courseId, bankId, 'share');
      if (!bank) throw notFound();
      if (bank.archivedAt) throw bankArchived();
      const created = await tx.insertQuestion({
        bankId: bank.id,
        courseId,
        createdById: user.id,
        content,
      });
      await tx.audit({
        action: QuestionBankAudit.QuestionCreated,
        actorId: user.id,
        targetType: 'question',
        targetId: created.id,
        metadata: { courseId, bankId: bank.id, revision: 1, type: content.type },
        ...ctxAudit(ctx),
      });
      return created;
    });
    return (await this.questionViews(this.store.read, [question]))[0]!;
  }

  /**
   * Saves new content as the next revision (earlier revisions never change). `baseRevision`
   * must be the revision the editor started from; otherwise someone else saved in between
   * (409 STALE_REVISION) and nothing is overwritten.
   */
  async reviseQuestion(
    user: AuthUser,
    courseId: string,
    bankId: string,
    questionId: string,
    input: QuestionInput & { baseRevision: number },
    ctx: RequestContext,
  ): Promise<QuestionView> {
    const content = this.content(input);
    const question = await this.store.transaction(async (tx) => {
      await this.editAccess(tx, user, courseId, 'question.revise', ctx);
      const bank = await tx.lockBank(courseId, bankId, 'share');
      if (!bank) throw notFound();
      const current = await tx.lockQuestion(bank.id, questionId);
      if (!current) throw notFound();
      if (bank.archivedAt) throw bankArchived();
      if (current.retiredAt) throw questionRetired();
      if (current.currentRevision !== input.baseRevision) {
        throw new AccessError(
          409,
          'STALE_REVISION',
          `The question was changed meanwhile (now revision ${current.currentRevision}). Reload it and try again.`,
        );
      }
      const revisionNumber = current.currentRevision + 1;
      const revised = await tx.reviseQuestion(current.id, {
        revisionNumber,
        createdById: user.id,
        content,
      });
      await tx.audit({
        action: QuestionBankAudit.QuestionRevised,
        actorId: user.id,
        targetType: 'question',
        targetId: current.id,
        metadata: {
          courseId,
          bankId: bank.id,
          fromRevision: current.currentRevision,
          revision: revisionNumber,
          type: content.type,
        },
        ...ctxAudit(ctx),
      });
      return revised;
    });
    return (await this.questionViews(this.store.read, [question]))[0]!;
  }

  /** One-way soft delete: retired questions are no longer offered for new quizzes. */
  async retireQuestion(
    user: AuthUser,
    courseId: string,
    bankId: string,
    questionId: string,
    ctx: RequestContext,
  ): Promise<void> {
    await this.store.transaction(async (tx) => {
      await this.editAccess(tx, user, courseId, 'question.retire', ctx);
      const bank = await tx.lockBank(courseId, bankId, 'share');
      if (!bank) throw notFound();
      const current = await tx.lockQuestion(bank.id, questionId);
      if (!current) throw notFound();
      if (bank.archivedAt) throw bankArchived();
      if (current.retiredAt) throw questionRetired();
      await tx.retireQuestion(current.id, { retiredAt: this.clock.now(), retiredById: user.id });
      await tx.audit({
        action: QuestionBankAudit.QuestionRetired,
        actorId: user.id,
        targetType: 'question',
        targetId: current.id,
        metadata: { courseId, bankId: bank.id, revision: current.currentRevision },
        ...ctxAudit(ctx),
      });
    });
  }

  // ── Helpers ──────────────────────────────────────────────────────────────────────────────

  private content(input: QuestionInput) {
    const content = buildQuestionContent(input, this.newId);
    const problems = validateQuestionContent(content);
    if (problems.length) {
      throw new AccessError(
        422,
        'INVALID_QUESTION',
        problems.map((p) => `${p.field}: ${p.message}`).join(' '),
      );
    }
    return content;
  }

  private async bankViews(
    db: QuestionBankReader,
    banks: QuestionBankRecord[],
  ): Promise<QuestionBankView[]> {
    const [counts, users] = await Promise.all([
      db.countActiveQuestions(banks.map((b) => b.id)),
      db.getUsers([...new Set(banks.map((b) => b.createdById))]),
    ]);
    const byId = new Map(users.map((u) => [u.id, u]));
    return banks.map((b) => ({
      id: b.id,
      courseId: b.courseId,
      name: b.name,
      description: b.description,
      status: b.archivedAt ? 'ARCHIVED' : 'ACTIVE',
      questionCount: counts.get(b.id) ?? 0,
      createdBy: summary(byId.get(b.createdById)),
      archivedAt: b.archivedAt,
      createdAt: b.createdAt,
      updatedAt: b.updatedAt,
    }));
  }

  private async questionViews(
    db: QuestionBankReader,
    questions: QuestionRecord[],
  ): Promise<QuestionView[]> {
    const ids = new Set(questions.flatMap((q) => [q.createdById, q.revisedById]));
    const byId = new Map((await db.getUsers([...ids])).map((u) => [u.id, u]));
    return questions.map((q) => ({
      id: q.id,
      bankId: q.bankId,
      courseId: q.courseId,
      revision: q.currentRevision,
      status: q.retiredAt ? 'RETIRED' : 'ACTIVE',
      type: q.content.type,
      prompt: q.content.prompt,
      topic: q.content.topic,
      difficulty: q.content.difficulty,
      explanation: q.content.explanation,
      options: q.content.options.map((o) => ({ ...o })),
      createdBy: summary(byId.get(q.createdById)),
      revisedBy: summary(byId.get(q.revisedById)),
      retiredAt: q.retiredAt,
      createdAt: q.createdAt,
      updatedAt: q.updatedAt,
    }));
  }
}

function blankToNull(s: string | null | undefined): string | null {
  const t = s?.trim() ?? '';
  return t === '' ? null : t;
}

const nameTaken = () =>
  new AccessError(
    409,
    'BANK_NAME_TAKEN',
    'This course already has a question bank with that name.',
  );

const questionRetired = () =>
  new AccessError(409, 'QUESTION_RETIRED', 'This question is retired and read-only.');
