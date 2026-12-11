import { Router } from 'express';
import { z } from 'zod';
import { validate, validated } from '../../../shared/http/validate.js';
import { requestContext, rethrowAccessError } from '../../access/presentation/accessRouter.js';
import type { AuthGuards } from '../../auth/presentation/authGuards.js';
import {
  MAX_LEARNERS_PER_ASSIGNMENT,
  type EnrolmentService,
} from '../application/enrolmentService.js';

const Id = z.uuid();
const CourseParams = z.strictObject({ courseId: Id });
const NotificationParams = z.strictObject({ notificationId: Id });
const Limit = z.coerce.number().int().min(1).max(100).default(25);
const PageQuery = z.strictObject({ limit: Limit, cursor: Id.optional() });
const NotificationQuery = z.strictObject({
  limit: Limit,
  cursor: Id.optional(),
  unreadOnly: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});
const DirectoryQuery = z.strictObject({
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

/**
 * Assignment body. Strict: the course comes from the path, the assigner from the session and
 * the version from the server — `courseVersionId`, `assignedById`, `status` or `ownerId` in the
 * request are unknown fields (400).
 */
const AssignmentBody = z.strictObject({
  learnerIds: z
    .array(Id)
    .min(1, 'Select at least one learner.')
    .max(MAX_LEARNERS_PER_ASSIGNMENT)
    .refine((ids) => new Set(ids).size === ids.length, 'Each learner may be listed once.'),
});

/** Learner assignment (SCRUM-20), "My Courses" and notifications. */
export function enrolmentRouter(deps: {
  guards: AuthGuards;
  enrolments: EnrolmentService;
}): Router {
  const router = Router();
  const { authenticated } = deps.guards;
  const enrolments = deps.enrolments;

  router.get(
    '/learners',
    ...authenticated,
    validate({ query: DirectoryQuery }),
    async (req, res) => {
      try {
        const { q, limit } = validated<z.infer<typeof DirectoryQuery>>(req, 'query');
        res.json(await enrolments.learnerDirectory(req.auth!.user, q || undefined, limit));
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.post(
    '/courses/:courseId/assignments',
    ...authenticated,
    validate({ params: CourseParams, body: AssignmentBody }),
    async (req, res) => {
      try {
        const { courseId } = validated<z.infer<typeof CourseParams>>(req, 'params');
        const { learnerIds } = validated<z.infer<typeof AssignmentBody>>(req, 'body');
        const result = await enrolments.assign(
          req.auth!.user,
          courseId,
          learnerIds,
          requestContext(req),
        );
        res.status(result.assigned.length > 0 ? 201 : 200).json(result);
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.get(
    '/courses/:courseId/assignments',
    ...authenticated,
    validate({ params: CourseParams, query: PageQuery }),
    async (req, res) => {
      try {
        const { courseId } = validated<z.infer<typeof CourseParams>>(req, 'params');
        const page = validated<z.infer<typeof PageQuery>>(req, 'query');
        res.json(await enrolments.listCourseAssignments(req.auth!.user, courseId, page));
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.get('/me/courses', ...authenticated, validate({ query: PageQuery }), async (req, res) => {
    try {
      const page = validated<z.infer<typeof PageQuery>>(req, 'query');
      res.json(await enrolments.myCourses(req.auth!.user, page));
    } catch (err) {
      rethrowAccessError(err);
    }
  });

  router.get(
    '/me/notifications',
    ...authenticated,
    validate({ query: NotificationQuery }),
    async (req, res) => {
      try {
        const query = validated<z.infer<typeof NotificationQuery>>(req, 'query');
        res.json(await enrolments.notifications(req.auth!.user, query));
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.post(
    '/me/notifications/:notificationId/read',
    ...authenticated,
    validate({ params: NotificationParams }),
    async (req, res) => {
      try {
        const { notificationId } = validated<z.infer<typeof NotificationParams>>(req, 'params');
        res.json(
          await enrolments.markNotificationRead(
            req.auth!.user,
            notificationId,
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
