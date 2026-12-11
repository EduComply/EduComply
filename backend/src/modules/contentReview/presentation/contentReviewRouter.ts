import { Router } from 'express';
import { z } from 'zod';
import { validate, validated } from '../../../shared/http/validate.js';
import { requestContext, rethrowAccessError } from '../../access/presentation/accessRouter.js';
import type { AuthGuards } from '../../auth/presentation/authGuards.js';
import type { ContentReviewService } from '../application/contentReviewService.js';
import {
  REVIEW_COMMENT_MAX,
  REVIEW_DECISIONS,
  REVIEW_STATES,
  type ReviewState,
} from '../domain/reviewWorkflow.js';

const Id = z.uuid();
const VideoParams = z.strictObject({ videoId: Id });
const CourseParams = z.strictObject({ courseId: Id });
const Revision = z.number().int().min(1);

/** Strict: status, submitter and reviewer come from the server, never from the request. */
const SubmitBody = z.strictObject({ revision: Revision });
const ReviewBody = z.strictObject({
  revision: Revision,
  decision: z.enum(REVIEW_DECISIONS),
  comment: z.string().max(REVIEW_COMMENT_MAX).nullable().optional(),
});

/** `state` filter: one state, or ALL. */
const listQuery = (defaultState: ReviewState | 'ALL') =>
  z.strictObject({
    state: z.enum([...REVIEW_STATES, 'ALL']).default(defaultState),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    cursor: Id.optional(),
  });
const QueueQuery = listQuery('SUBMITTED');
const SubmissionsQuery = listQuery('ALL');
const statesOf = (s: ReviewState | 'ALL'): ReviewState[] =>
  s === 'ALL' ? [...REVIEW_STATES] : [s];

/** Content submission and Teacher review of video lessons (SCRUM-57). */
export function contentReviewRouter(deps: {
  guards: AuthGuards;
  reviews: ContentReviewService;
}): Router {
  const router = Router();
  const { authenticated } = deps.guards;
  const reviews = deps.reviews;

  router.post(
    '/videos/:videoId/submit',
    ...authenticated,
    validate({ params: VideoParams, body: SubmitBody }),
    async (req, res) => {
      try {
        const { videoId } = validated<z.infer<typeof VideoParams>>(req, 'params');
        const { revision } = validated<z.infer<typeof SubmitBody>>(req, 'body');
        res.json(await reviews.submit(req.auth!.user, videoId, revision, requestContext(req)));
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.post(
    '/videos/:videoId/review',
    ...authenticated,
    validate({ params: VideoParams, body: ReviewBody }),
    async (req, res) => {
      try {
        const { videoId } = validated<z.infer<typeof VideoParams>>(req, 'params');
        const body = validated<z.infer<typeof ReviewBody>>(req, 'body');
        res.json(await reviews.review(req.auth!.user, videoId, body, requestContext(req)));
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.get(
    '/videos/:videoId/reviews',
    ...authenticated,
    validate({ params: VideoParams }),
    async (req, res) => {
      try {
        const { videoId } = validated<z.infer<typeof VideoParams>>(req, 'params');
        res.json(await reviews.videoReviews(req.auth!.user, videoId));
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.get(
    '/courses/:courseId/reviews',
    ...authenticated,
    validate({ params: CourseParams, query: QueueQuery }),
    async (req, res) => {
      try {
        const { courseId } = validated<z.infer<typeof CourseParams>>(req, 'params');
        const { state, limit, cursor } = validated<z.infer<typeof QueueQuery>>(req, 'query');
        res.json(
          await reviews.courseQueue(req.auth!.user, courseId, {
            states: statesOf(state),
            limit,
            cursor,
          }),
        );
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.get(
    '/me/submissions',
    ...authenticated,
    validate({ query: SubmissionsQuery }),
    async (req, res) => {
      try {
        const { state, limit, cursor } = validated<z.infer<typeof SubmissionsQuery>>(req, 'query');
        res.json(
          await reviews.mySubmissions(req.auth!.user, { states: statesOf(state), limit, cursor }),
        );
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  return router;
}
