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
import type { PublishService } from '../application/publishService.js';
import type { SegmentService } from '../application/segmentService.js';
import type { VideoService } from '../application/videoService.js';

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

// ── SCRUM-17 course edit and archive ──
/** Strict: ownerId, status or courseCode cannot be changed through this body. */
const CoursePatchBody = z
  .strictObject({
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(5000).nullable().optional(),
  })
  .refine((b) => Object.keys(b).length > 0, { message: 'Change at least one field.' });
const ArchiveBody = z.strictObject({ reason: z.string().trim().min(3).max(500) });

// ── SCRUM-17 video lessons ──
const ModuleParams = z.strictObject({ courseId: Id, versionId: Id, moduleId: Id });
const VideoIdParams = z.strictObject({ videoId: Id });
const Title = z.string().trim().min(1).max(200);
const Description = z.string().trim().max(5000);
/** 1 second to 24 hours. Set from the uploaded file in Sprint 3; entered by hand until then. */
const Duration = z.number().int().min(1).max(86_400);
/** Video reference: an object-storage key or an https URL (private delivery in Sprint 3). */
const StorageKey = z.string().trim().min(1).max(500);
const WatchPercent = z.number().int().min(1).max(100);
/** Strict: moduleId, versionId, sequenceOrder or createdById in the body are rejected (400). */
const VideoBody = z.strictObject({
  title: Title,
  description: Description.optional(),
  durationSeconds: Duration.optional(),
  storageKey: StorageKey.optional(),
  requiredWatchPercent: WatchPercent.optional(),
});
const VideoPatchBody = z
  .strictObject({
    title: Title.optional(),
    description: Description.nullable().optional(),
    durationSeconds: Duration.nullable().optional(),
    storageKey: StorageKey.nullable().optional(),
    requiredWatchPercent: WatchPercent.optional(),
  })
  .refine((b) => Object.keys(b).length > 0, { message: 'Change at least one field.' });
const VideoOrderBody = z.strictObject({ videoIds: z.array(Id).min(1).max(500) });

// ── SCRUM-61 sensitive video segments ──
const SegmentIdParams = z.strictObject({ segmentId: Id });
const Seconds = z.number().int().min(0).max(86_400);
const WarningText = z.string().trim().min(1).max(500);
/** Strict: status, approvedBy or videoId in the body are rejected (400). */
const SegmentBody = z.strictObject({
  startSeconds: Seconds,
  endSeconds: Seconds,
  warningText: WarningText,
});
const SegmentPatchBody = z
  .strictObject({
    startSeconds: Seconds.optional(),
    endSeconds: Seconds.optional(),
    warningText: WarningText.optional(),
  })
  .refine((b) => Object.keys(b).length > 0, { message: 'Change at least one field.' });
const ReviewBody = z.strictObject({
  decision: z.enum(['APPROVE', 'REJECT']),
  comment: z.string().trim().min(3).max(1000).optional(),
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
export function coursesRouter(deps: {
  guards: AuthGuards;
  courses: CourseService;
  videos: VideoService;
  segments: SegmentService;
  publishing: PublishService;
}): Router {
  const router = Router();
  const { authenticated } = deps.guards;
  const { courses, videos, segments, publishing } = deps;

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

  router.patch(
    '/courses/:courseId',
    ...authenticated,
    validate({ params: CourseIdParams, body: CoursePatchBody }),
    async (req, res) => {
      try {
        const { courseId } = validated<z.infer<typeof CourseIdParams>>(req, 'params');
        const body = validated<z.infer<typeof CoursePatchBody>>(req, 'body');
        res.json(await courses.update(req.auth!.user, courseId, body, requestContext(req)));
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.post(
    '/courses/:courseId/archive',
    ...authenticated,
    validate({ params: CourseIdParams, body: ArchiveBody }),
    async (req, res) => {
      try {
        const { courseId } = validated<z.infer<typeof CourseIdParams>>(req, 'params');
        const { reason } = validated<z.infer<typeof ArchiveBody>>(req, 'body');
        res.json(await courses.archive(req.auth!.user, courseId, reason, requestContext(req)));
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

  router.post(
    '/courses/:courseId/versions',
    ...authenticated,
    validate({ params: CourseIdParams }),
    async (req, res) => {
      try {
        const { courseId } = validated<z.infer<typeof CourseIdParams>>(req, 'params');
        const version = await courses.createDraftVersion(
          req.auth!.user,
          courseId,
          requestContext(req),
        );
        res
          .status(201)
          .location(`/api/v1/courses/${courseId}/versions/${version.id}`)
          .json(version);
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

  // ── SCRUM-17: video lessons ──
  const moduleVideos = '/courses/:courseId/versions/:versionId/modules/:moduleId/videos';

  router.get(
    moduleVideos,
    ...authenticated,
    validate({ params: ModuleParams }),
    async (req, res) => {
      try {
        const { courseId, versionId, moduleId } = validated<z.infer<typeof ModuleParams>>(
          req,
          'params',
        );
        res.json({ data: await videos.list(req.auth!.user, courseId, versionId, moduleId) });
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.post(
    moduleVideos,
    ...authenticated,
    validate({ params: ModuleParams, body: VideoBody }),
    async (req, res) => {
      try {
        const { courseId, versionId, moduleId } = validated<z.infer<typeof ModuleParams>>(
          req,
          'params',
        );
        const body = validated<z.infer<typeof VideoBody>>(req, 'body');
        const video = await videos.create(
          req.auth!.user,
          courseId,
          versionId,
          moduleId,
          body,
          requestContext(req),
        );
        res.status(201).location(`/api/v1/videos/${video.id}`).json(video);
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.put(
    `${moduleVideos}/order`,
    ...authenticated,
    validate({ params: ModuleParams, body: VideoOrderBody }),
    async (req, res) => {
      try {
        const { courseId, versionId, moduleId } = validated<z.infer<typeof ModuleParams>>(
          req,
          'params',
        );
        const { videoIds } = validated<z.infer<typeof VideoOrderBody>>(req, 'body');
        res.json({
          data: await videos.reorder(
            req.auth!.user,
            courseId,
            versionId,
            moduleId,
            videoIds,
            requestContext(req),
          ),
        });
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.get(
    '/videos/:videoId',
    ...authenticated,
    validate({ params: VideoIdParams }),
    async (req, res) => {
      try {
        const { videoId } = validated<z.infer<typeof VideoIdParams>>(req, 'params');
        res.json(await videos.get(req.auth!.user, videoId));
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.patch(
    '/videos/:videoId',
    ...authenticated,
    validate({ params: VideoIdParams, body: VideoPatchBody }),
    async (req, res) => {
      try {
        const { videoId } = validated<z.infer<typeof VideoIdParams>>(req, 'params');
        const body = validated<z.infer<typeof VideoPatchBody>>(req, 'body');
        res.json(await videos.update(req.auth!.user, videoId, body, requestContext(req)));
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.delete(
    '/videos/:videoId',
    ...authenticated,
    validate({ params: VideoIdParams }),
    async (req, res) => {
      try {
        const { videoId } = validated<z.infer<typeof VideoIdParams>>(req, 'params');
        await videos.remove(req.auth!.user, videoId, requestContext(req));
        res.status(204).end();
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  // ── SCRUM-58 publishing ──
  router.get(
    '/courses/:courseId/versions/:versionId/publish-check',
    ...authenticated,
    validate({ params: VersionParams }),
    async (req, res) => {
      try {
        const { courseId, versionId } = validated<z.infer<typeof VersionParams>>(req, 'params');
        res.json(await publishing.check(req.auth!.user, courseId, versionId));
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.post(
    '/courses/:courseId/versions/:versionId/publish',
    ...authenticated,
    validate({ params: VersionParams }),
    async (req, res) => {
      try {
        const { courseId, versionId } = validated<z.infer<typeof VersionParams>>(req, 'params');
        res.json(
          await publishing.publish(req.auth!.user, courseId, versionId, requestContext(req)),
        );
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  // ── SCRUM-61 sensitive video segments ──
  router.get(
    '/videos/:videoId/segments',
    ...authenticated,
    validate({ params: VideoIdParams }),
    async (req, res) => {
      try {
        const { videoId } = validated<z.infer<typeof VideoIdParams>>(req, 'params');
        res.json({ data: await segments.list(req.auth!.user, videoId) });
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.post(
    '/videos/:videoId/segments',
    ...authenticated,
    validate({ params: VideoIdParams, body: SegmentBody }),
    async (req, res) => {
      try {
        const { videoId } = validated<z.infer<typeof VideoIdParams>>(req, 'params');
        const body = validated<z.infer<typeof SegmentBody>>(req, 'body');
        const segment = await segments.create(req.auth!.user, videoId, body, requestContext(req));
        res.status(201).location(`/api/v1/segments/${segment.id}`).json(segment);
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.patch(
    '/segments/:segmentId',
    ...authenticated,
    validate({ params: SegmentIdParams, body: SegmentPatchBody }),
    async (req, res) => {
      try {
        const { segmentId } = validated<z.infer<typeof SegmentIdParams>>(req, 'params');
        const body = validated<z.infer<typeof SegmentPatchBody>>(req, 'body');
        res.json(await segments.update(req.auth!.user, segmentId, body, requestContext(req)));
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.delete(
    '/segments/:segmentId',
    ...authenticated,
    validate({ params: SegmentIdParams }),
    async (req, res) => {
      try {
        const { segmentId } = validated<z.infer<typeof SegmentIdParams>>(req, 'params');
        await segments.remove(req.auth!.user, segmentId, requestContext(req));
        res.status(204).end();
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.post(
    '/segments/:segmentId/submit',
    ...authenticated,
    validate({ params: SegmentIdParams }),
    async (req, res) => {
      try {
        const { segmentId } = validated<z.infer<typeof SegmentIdParams>>(req, 'params');
        res.json(await segments.submit(req.auth!.user, segmentId, requestContext(req)));
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.post(
    '/segments/:segmentId/review',
    ...authenticated,
    validate({ params: SegmentIdParams, body: ReviewBody }),
    async (req, res) => {
      try {
        const { segmentId } = validated<z.infer<typeof SegmentIdParams>>(req, 'params');
        const body = validated<z.infer<typeof ReviewBody>>(req, 'body');
        res.json(await segments.review(req.auth!.user, segmentId, body, requestContext(req)));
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
