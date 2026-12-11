import { Router } from 'express';
import { z } from 'zod';
import { validate, validated } from '../../../shared/http/validate.js';
import { requestContext, rethrowAccessError } from '../../access/presentation/accessRouter.js';
import type { AuthGuards } from '../../auth/presentation/authGuards.js';
import type { LessonQuizService } from '../application/lessonQuizService.js';
import { MAX_QUIZ_QUESTIONS } from '../application/ports.js';

const Id = z.uuid();
const VideoParams = z.strictObject({ videoId: Id });
/** URL form of the quiz kind: /quizzes/pre or /quizzes/post. */
const KindParams = z.strictObject({
  videoId: Id,
  kind: z.enum(['pre', 'post']).transform((k): 'PRE' | 'POST' => (k === 'pre' ? 'PRE' : 'POST')),
});
const ViewQuery = z.strictObject({ view: z.enum(['staff', 'learner']).default('staff') });
/** The whole quiz in order; an empty list clears it. Duplicates are a 422 (use case). */
const QuizBody = z.strictObject({ questionIds: z.array(Id).max(MAX_QUIZ_QUESTIONS) });

/** SCRUM-59 pre-video and post-video quizzes of a video lesson. */
export function lessonQuizRouter(deps: {
  guards: AuthGuards;
  lessonQuizzes: LessonQuizService;
}): Router {
  const router = Router();
  const { authenticated } = deps.guards;
  const { lessonQuizzes } = deps;

  router.get(
    '/videos/:videoId/quizzes',
    ...authenticated,
    validate({ params: VideoParams, query: ViewQuery }),
    async (req, res) => {
      try {
        const { videoId } = validated<z.infer<typeof VideoParams>>(req, 'params');
        const { view } = validated<z.infer<typeof ViewQuery>>(req, 'query');
        res.json(
          view === 'learner'
            ? await lessonQuizzes.preview(req.auth!.user, videoId)
            : await lessonQuizzes.get(req.auth!.user, videoId),
        );
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.put(
    '/videos/:videoId/quizzes/:kind',
    ...authenticated,
    validate({ params: KindParams, body: QuizBody }),
    async (req, res) => {
      try {
        const { videoId, kind } = validated<z.infer<typeof KindParams>>(req, 'params');
        const { questionIds } = validated<z.infer<typeof QuizBody>>(req, 'body');
        res.json(
          await lessonQuizzes.replace(
            req.auth!.user,
            videoId,
            kind,
            questionIds,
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
