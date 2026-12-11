import { Router } from 'express';
import { z } from 'zod';
import { validate, validated } from '../../../shared/http/validate.js';
import { requestContext, rethrowAccessError } from '../../access/presentation/accessRouter.js';
import type { AuthGuards } from '../../auth/presentation/authGuards.js';
import type { QuestionBankService } from '../application/questionBankService.js';
import {
  QUESTION_DIFFICULTIES,
  QUESTION_LIMITS as L,
  QUESTION_TYPES,
  type QuestionInput,
} from '../domain/question.js';

const Id = z.uuid();
const CourseParams = z.strictObject({ courseId: Id });
const BankParams = z.strictObject({ courseId: Id, bankId: Id });
const QuestionParams = z.strictObject({ courseId: Id, bankId: Id, questionId: Id });

const Limit = z.coerce.number().int().min(1).max(100).default(25);
const Flag = z
  .enum(['true', 'false'])
  .optional()
  .transform((v) => v === 'true');

const BankListQuery = z.strictObject({
  limit: Limit,
  cursor: Id.optional(),
  includeArchived: Flag,
});
const QuestionListQuery = z.strictObject({
  limit: Limit,
  cursor: Id.optional(),
  includeRetired: Flag,
  topic: z.string().trim().min(1).max(L.topic).optional(),
  difficulty: z.enum(QUESTION_DIFFICULTIES).optional(),
  type: z.enum(QUESTION_TYPES).optional(),
});

const Text = (max: number) => z.string().trim().min(1).max(max);
/** Optional text: absent, null or blank all mean "none". */
const OptionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v ? v : null));

/**
 * Bank bodies. Strict: `courseId`, `ownerId`, `createdById` or `status` in the request is an
 * unknown field (400) — the course comes from the path, the author from the session.
 */
const BankBody = z.strictObject({
  name: Text(L.bankName),
  description: OptionalText(L.bankDescription),
});
const BankPatchBody = z
  .strictObject({
    name: Text(L.bankName).optional(),
    description: z.string().trim().max(L.bankDescription).nullable().optional(),
  })
  .refine((b) => b.name !== undefined || b.description !== undefined, {
    message: 'Send a name or a description to change.',
  });

const common = {
  prompt: Text(L.prompt),
  topic: OptionalText(L.topic),
  difficulty: z.enum(QUESTION_DIFFICULTIES),
  explanation: OptionalText(L.explanation),
};
const ChoiceOption = z.strictObject({
  text: Text(L.optionText),
  isCorrect: z.boolean(),
  feedback: OptionalText(L.optionFeedback),
});
const choiceOptions = z.array(ChoiceOption).min(L.options.min).max(L.options.max);

/**
 * Question content, by type. The server generates option ids and the two TRUE_FALSE options;
 * how the answers fit together (exactly one / at least one correct, no duplicate options) is
 * checked by the use case (422 INVALID_QUESTION) and again by the database.
 */
function questionBody<T extends z.ZodRawShape>(extra: T) {
  return z.discriminatedUnion('type', [
    z.strictObject({
      type: z.literal('SINGLE_CHOICE'),
      ...common,
      options: choiceOptions,
      ...extra,
    }),
    z.strictObject({
      type: z.literal('MULTIPLE_CHOICE'),
      ...common,
      options: choiceOptions,
      ...extra,
    }),
    z.strictObject({
      type: z.literal('TRUE_FALSE'),
      ...common,
      correctAnswer: z.boolean(),
      ...extra,
    }),
  ]);
}
const QuestionBody = questionBody({});
/** A revision names the revision the editor started from (optimistic concurrency). */
const RevisionBody = questionBody({ baseRevision: z.number().int().min(1) });

/** Course-scoped question bank endpoints (SCRUM-18). Answer keys only ever reach staff. */
export function questionBankRouter(deps: {
  guards: AuthGuards;
  questionBanks: QuestionBankService;
}): Router {
  const router = Router();
  const { authenticated } = deps.guards;
  const banks = deps.questionBanks;
  const base = '/courses/:courseId/question-banks';

  router.get(
    base,
    ...authenticated,
    validate({ params: CourseParams, query: BankListQuery }),
    async (req, res) => {
      try {
        const { courseId } = validated<z.infer<typeof CourseParams>>(req, 'params');
        const query = validated<z.infer<typeof BankListQuery>>(req, 'query');
        res.json(await banks.listBanks(req.auth!.user, courseId, query));
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.post(
    base,
    ...authenticated,
    validate({ params: CourseParams, body: BankBody }),
    async (req, res) => {
      try {
        const { courseId } = validated<z.infer<typeof CourseParams>>(req, 'params');
        const body = validated<z.infer<typeof BankBody>>(req, 'body');
        const bank = await banks.createBank(req.auth!.user, courseId, body, requestContext(req));
        res
          .status(201)
          .location(`/api/v1/courses/${courseId}/question-banks/${bank.id}`)
          .json(bank);
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.get(
    `${base}/:bankId`,
    ...authenticated,
    validate({ params: BankParams }),
    async (req, res) => {
      try {
        const { courseId, bankId } = validated<z.infer<typeof BankParams>>(req, 'params');
        res.json(await banks.getBank(req.auth!.user, courseId, bankId));
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.patch(
    `${base}/:bankId`,
    ...authenticated,
    validate({ params: BankParams, body: BankPatchBody }),
    async (req, res) => {
      try {
        const { courseId, bankId } = validated<z.infer<typeof BankParams>>(req, 'params');
        const body = validated<z.infer<typeof BankPatchBody>>(req, 'body');
        res.json(
          await banks.updateBank(req.auth!.user, courseId, bankId, body, requestContext(req)),
        );
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.post(
    `${base}/:bankId/archive`,
    ...authenticated,
    validate({ params: BankParams }),
    async (req, res) => {
      try {
        const { courseId, bankId } = validated<z.infer<typeof BankParams>>(req, 'params');
        res.json(await banks.archiveBank(req.auth!.user, courseId, bankId, requestContext(req)));
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.get(
    `${base}/:bankId/questions`,
    ...authenticated,
    validate({ params: BankParams, query: QuestionListQuery }),
    async (req, res) => {
      try {
        const { courseId, bankId } = validated<z.infer<typeof BankParams>>(req, 'params');
        const query = validated<z.infer<typeof QuestionListQuery>>(req, 'query');
        res.json(await banks.listQuestions(req.auth!.user, courseId, bankId, query));
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.post(
    `${base}/:bankId/questions`,
    ...authenticated,
    validate({ params: BankParams, body: QuestionBody }),
    async (req, res) => {
      try {
        const { courseId, bankId } = validated<z.infer<typeof BankParams>>(req, 'params');
        const body = validated<QuestionInput>(req, 'body');
        const question = await banks.createQuestion(
          req.auth!.user,
          courseId,
          bankId,
          body,
          requestContext(req),
        );
        res
          .status(201)
          .location(`/api/v1/courses/${courseId}/question-banks/${bankId}/questions/${question.id}`)
          .json(question);
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.get(
    `${base}/:bankId/questions/:questionId`,
    ...authenticated,
    validate({ params: QuestionParams }),
    async (req, res) => {
      try {
        const { courseId, bankId, questionId } = validated<z.infer<typeof QuestionParams>>(
          req,
          'params',
        );
        res.json(await banks.getQuestion(req.auth!.user, courseId, bankId, questionId));
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.put(
    `${base}/:bankId/questions/:questionId`,
    ...authenticated,
    validate({ params: QuestionParams, body: RevisionBody }),
    async (req, res) => {
      try {
        const { courseId, bankId, questionId } = validated<z.infer<typeof QuestionParams>>(
          req,
          'params',
        );
        const body = validated<QuestionInput & { baseRevision: number }>(req, 'body');
        res.json(
          await banks.reviseQuestion(
            req.auth!.user,
            courseId,
            bankId,
            questionId,
            body,
            requestContext(req),
          ),
        );
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.delete(
    `${base}/:bankId/questions/:questionId`,
    ...authenticated,
    validate({ params: QuestionParams }),
    async (req, res) => {
      try {
        const { courseId, bankId, questionId } = validated<z.infer<typeof QuestionParams>>(
          req,
          'params',
        );
        await banks.retireQuestion(
          req.auth!.user,
          courseId,
          bankId,
          questionId,
          requestContext(req),
        );
        res.status(204).end();
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  return router;
}
