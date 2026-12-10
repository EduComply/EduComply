import { Router } from 'express';
import { z } from 'zod';
import { validate, validated } from '../../../shared/http/validate.js';
import { requestContext, rethrowAccessError } from '../../access/presentation/accessRouter.js';
import type { AuthGuards } from '../../auth/presentation/authGuards.js';
import type { CourseService } from '../application/courseService.js';
import {
  ASSESSMENT_LIMITS as L,
  QUESTION_DIFFICULTIES,
  SELECTION_MODES,
} from '../domain/assessmentConfig.js';

const Id = z.uuid();
const CourseIdParams = z.strictObject({ courseId: Id });
const VersionParams = z.strictObject({ courseId: Id, versionId: Id });
const ListQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: Id.optional(),
});
/**
 * Course creation body. Strict: an `ownerId`, `createdById` or `status` in the request is an
 * unknown field (400) — ownership is always assigned by the server.
 */
const CourseBody = z.strictObject({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(5000).optional(),
  courseCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9-]{2,19}$/, '3–20 letters, digits or hyphens')
    .optional(),
});
const ModuleBody = z.strictObject({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(5000).optional(),
});

const wholeNumber = (min: number, max: number) => z.number().int().min(min).max(max);
/**
 * Final-assessment settings (SCRUM-19). Strict: no ids, owner or status from the client. How
 * the fields fit together (rule totals, duplicates) is checked by the use case (422).
 */
const AssessmentConfigBody = z.strictObject({
  passMarkPercent: wholeNumber(L.passMarkPercent.min, L.passMarkPercent.max),
  maxAttempts: wholeNumber(L.maxAttempts.min, L.maxAttempts.max),
  questionCount: wholeNumber(L.questionCount.min, L.questionCount.max),
  selectionMode: z.enum(SELECTION_MODES),
  questionBankId: Id.nullable().default(null),
  rules: z
    .array(
      z.strictObject({
        topic: z.string().trim().max(L.topicLength.max).nullable().default(null),
        difficulty: z.enum(QUESTION_DIFFICULTIES).nullable().default(null),
        questionCount: wholeNumber(1, L.questionCount.max),
      }),
    )
    .max(L.rules.max)
    .default([]),
});

/** Minimum course ownership, version and module endpoints (Phase 2 foundation). */
export function coursesRouter(deps: { guards: AuthGuards; courses: CourseService }): Router {
  const router = Router();
  const { authenticated } = deps.guards;
  const courses = deps.courses;

  router.get('/courses', ...authenticated, validate({ query: ListQuery }), async (req, res) => {
    try {
      const { limit, cursor } = validated<z.infer<typeof ListQuery>>(req, 'query');
      res.json(await courses.listOwned(req.auth!.user, limit, cursor));
    } catch (err) {
      rethrowAccessError(err);
    }
  });

  router.post('/courses', ...authenticated, validate({ body: CourseBody }), async (req, res) => {
    try {
      const body = validated<z.infer<typeof CourseBody>>(req, 'body');
      const course = await courses.create(req.auth!.user, body, requestContext(req));
      res.status(201).location(`/api/v1/courses/${course.id}`).json(course);
    } catch (err) {
      rethrowAccessError(err);
    }
  });

  router.get(
    '/courses/:courseId',
    ...authenticated,
    validate({ params: CourseIdParams }),
    async (req, res) => {
      try {
        const { courseId } = validated<z.infer<typeof CourseIdParams>>(req, 'params');
        res.json(await courses.get(req.auth!.user, courseId));
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.get(
    '/courses/:courseId/versions',
    ...authenticated,
    validate({ params: CourseIdParams }),
    async (req, res) => {
      try {
        const { courseId } = validated<z.infer<typeof CourseIdParams>>(req, 'params');
        res.json({ data: await courses.listVersions(req.auth!.user, courseId) });
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.get(
    '/courses/:courseId/versions/:versionId',
    ...authenticated,
    validate({ params: VersionParams }),
    async (req, res) => {
      try {
        const { courseId, versionId } = validated<z.infer<typeof VersionParams>>(req, 'params');
        res.json(await courses.getVersion(req.auth!.user, courseId, versionId));
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.post(
    '/courses/:courseId/versions/:versionId/modules',
    ...authenticated,
    validate({ params: VersionParams, body: ModuleBody }),
    async (req, res) => {
      try {
        const { courseId, versionId } = validated<z.infer<typeof VersionParams>>(req, 'params');
        const body = validated<z.infer<typeof ModuleBody>>(req, 'body');
        res
          .status(201)
          .json(
            await courses.createModule(
              req.auth!.user,
              courseId,
              versionId,
              body,
              requestContext(req),
            ),
          );
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.get(
    '/courses/:courseId/versions/:versionId/assessment-config',
    ...authenticated,
    validate({ params: VersionParams }),
    async (req, res) => {
      try {
        const { courseId, versionId } = validated<z.infer<typeof VersionParams>>(req, 'params');
        res.json(await courses.getAssessmentConfig(req.auth!.user, courseId, versionId));
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.put(
    '/courses/:courseId/versions/:versionId/assessment-config',
    ...authenticated,
    validate({ params: VersionParams, body: AssessmentConfigBody }),
    async (req, res) => {
      try {
        const { courseId, versionId } = validated<z.infer<typeof VersionParams>>(req, 'params');
        const body = validated<z.infer<typeof AssessmentConfigBody>>(req, 'body');
        res.json(
          await courses.saveAssessmentConfig(
            req.auth!.user,
            courseId,
            versionId,
            body,
            requestContext(req),
          ),
        );
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  return router;
}
