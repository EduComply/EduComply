import { Router } from 'express';
import { z } from 'zod';
import { validate, validated } from '../../../shared/http/validate.js';
import { requestContext, rethrowAccessError } from '../../access/presentation/accessRouter.js';
import type { AuthGuards } from '../../auth/presentation/authGuards.js';
import type { CheckpointService } from '../application/checkpointService.js';

const Id = z.uuid();
const VideoParams = z.strictObject({ videoId: Id });
const CheckpointParams = z.strictObject({ videoId: Id, checkpointId: Id });
/** Whole seconds, 0 to 24 hours (the lesson duration limit). */
const Seconds = z.number().int().min(0).max(86_400);
/** Strict: videoId, createdById or unknown fields in the body are rejected (400). */
const CheckpointBody = z.strictObject({
  timestampSeconds: Seconds,
  replayFromSeconds: Seconds,
  questionId: Id,
});
const CheckpointPatchBody = z
  .strictObject({
    timestampSeconds: Seconds.optional(),
    replayFromSeconds: Seconds.optional(),
    questionId: Id.optional(),
  })
  .refine((b) => Object.keys(b).length > 0, { message: 'Change at least one field.' });

/** SCRUM-60 checkpoint questions at video timestamps. */
export function checkpointRouter(deps: {
  guards: AuthGuards;
  checkpoints: CheckpointService;
}): Router {
  const router = Router();
  const { authenticated } = deps.guards;
  const { checkpoints } = deps;

  router.get(
    '/videos/:videoId/checkpoints',
    ...authenticated,
    validate({ params: VideoParams }),
    async (req, res) => {
      try {
        const { videoId } = validated<z.infer<typeof VideoParams>>(req, 'params');
        res.json({ data: await checkpoints.list(req.auth!.user, videoId) });
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.post(
    '/videos/:videoId/checkpoints',
    ...authenticated,
    validate({ params: VideoParams, body: CheckpointBody }),
    async (req, res) => {
      try {
        const { videoId } = validated<z.infer<typeof VideoParams>>(req, 'params');
        const body = validated<z.infer<typeof CheckpointBody>>(req, 'body');
        const created = await checkpoints.create(
          req.auth!.user,
          videoId,
          body,
          requestContext(req),
        );
        res
          .status(201)
          .location(`/api/v1/videos/${videoId}/checkpoints/${created.id}`)
          .json(created);
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.patch(
    '/videos/:videoId/checkpoints/:checkpointId',
    ...authenticated,
    validate({ params: CheckpointParams, body: CheckpointPatchBody }),
    async (req, res) => {
      try {
        const { videoId, checkpointId } = validated<z.infer<typeof CheckpointParams>>(
          req,
          'params',
        );
        const body = validated<z.infer<typeof CheckpointPatchBody>>(req, 'body');
        res.json(
          await checkpoints.update(
            req.auth!.user,
            videoId,
            checkpointId,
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
    '/videos/:videoId/checkpoints/:checkpointId',
    ...authenticated,
    validate({ params: CheckpointParams }),
    async (req, res) => {
      try {
        const { videoId, checkpointId } = validated<z.infer<typeof CheckpointParams>>(
          req,
          'params',
        );
        await checkpoints.remove(req.auth!.user, videoId, checkpointId, requestContext(req));
        res.status(204).end();
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  return router;
}
