import { Router } from 'express';
import { z } from 'zod';
import { validate, validated } from '../../../shared/http/validate.js';
import { requestContext, rethrowAccessError } from '../../access/presentation/accessRouter.js';
import type { AuthGuards } from '../../auth/presentation/authGuards.js';
import type { CourseService } from '../application/courseService.js';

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

  return router;
}
