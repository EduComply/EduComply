import { Router, type Request } from 'express';
import { z } from 'zod';
import { HttpError } from '../../../shared/http/problem.js';
import { validate, validated } from '../../../shared/http/validate.js';
import type { RequestContext } from '../../auth/application/ports.js';
import type { AuthGuards } from '../../auth/presentation/authGuards.js';
import { AccessError } from '../application/errors.js';
import type { AccessService } from '../application/accessService.js';
import { ENTITLEMENT_STATUSES } from '../domain/entitlements.js';

const TITLES: Record<number, string> = {
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  422: 'Unprocessable Content',
};

/** Maps application errors to RFC 9457 problems; anything else goes to the error handler. */
export function rethrowAccessError(err: unknown): never {
  if (err instanceof AccessError) {
    throw new HttpError(err.status, err.code, TITLES[err.status] ?? 'Error', {
      detail: err.message,
      ...(err.errors ? { errors: err.errors } : {}),
    });
  }
  throw err;
}

export const requestContext = (req: Request): RequestContext => ({
  ...(typeof req.id === 'string' ? { requestId: req.id } : {}),
  ...(req.ip ? { ip: req.ip } : {}),
});

const Id = z.uuid();
const Reason = z.string().trim().min(5).max(500);
const ReasonBody = z.strictObject({ reason: Reason });
const UserIdParams = z.strictObject({ userId: Id });
const EntitlementIdParams = z.strictObject({ entitlementId: Id });
const PermissionIdParams = z.strictObject({ permissionId: Id });
const CourseIdParams = z.strictObject({ courseId: Id });

const EntitlementBody = z
  .strictObject({
    canCreateCourse: z.boolean(),
    canPublishCourse: z.boolean(),
    activate: z.boolean(),
    validFrom: z.iso.datetime({ offset: true }).optional(),
    expiresAt: z.iso.datetime({ offset: true }).nullable().optional(),
    reason: Reason,
  })
  .transform((b) => ({
    ...b,
    validFrom: b.validFrom ? new Date(b.validFrom) : undefined,
    expiresAt: b.expiresAt ? new Date(b.expiresAt) : null,
  }));

const EntitlementQuery = z.strictObject({
  status: z.enum(ENTITLEMENT_STATUSES).optional(),
  userId: Id.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: Id.optional(),
});

/** Grant / update body. `canView` is mandatory and must be true (every grant includes view). */
const ScopeFields = {
  scopeType: z.enum(['ENTIRE_COURSE', 'SELECTED_MODULES']),
  courseVersionId: Id.optional(),
  moduleIds: z.array(Id).min(1).max(200).optional(),
  canView: z.literal(true, { error: 'Every grant includes viewing the assigned content' }),
  canEditVideos: z.boolean(),
  canEditQuizzes: z.boolean(),
  canSubmit: z.boolean(),
  reason: z.string().trim().max(500).optional(),
};
const PermissionUpdateBody = z.strictObject(ScopeFields);
const PermissionGrantBody = z.strictObject({ creatorId: Id, ...ScopeFields });

const DirectoryQuery = z.strictObject({
  q: z.string().trim().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
const IncludeRevokedQuery = z.strictObject({
  includeRevoked: z.enum(['true', 'false']).optional(),
});

/**
 * Phase 2 access endpoints: effective permissions, Admin entitlement management and
 * Teacher → Course Creator delegation. Every route authenticates (session + CSRF on unsafe
 * methods + rate limit); the use cases apply the central authorization policies.
 */
export function accessRouter(deps: { guards: AuthGuards; access: AccessService }): Router {
  const router = Router();
  const { authenticated } = deps.guards;
  const access = deps.access;

  // ── Signed-in user ──
  router.get('/me/permissions', ...authenticated, async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await access.myPermissions(req.auth!.user));
  });

  router.get('/me/entitlements', ...authenticated, async (req, res) => {
    res
      .set('Cache-Control', 'no-store')
      .json({ data: await access.myEntitlements(req.auth!.user) });
  });

  router.get('/me/creator-permissions', ...authenticated, async (req, res) => {
    try {
      res.json({ data: await access.myDelegatedAccess(req.auth!.user) });
    } catch (err) {
      rethrowAccessError(err);
    }
  });

  router.get('/me/granted-creator-permissions', ...authenticated, async (req, res) => {
    try {
      res.json({ data: await access.grantedByMe(req.auth!.user) });
    } catch (err) {
      rethrowAccessError(err);
    }
  });

  // ── Admin: entitlements ──
  router.get(
    '/entitlements',
    ...authenticated,
    validate({ query: EntitlementQuery }),
    async (req, res) => {
      try {
        const q = validated<z.infer<typeof EntitlementQuery>>(req, 'query');
        res.json(await access.searchEntitlements(req.auth!.user, q));
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.get(
    '/users/:userId/entitlements',
    ...authenticated,
    validate({ params: UserIdParams }),
    async (req, res) => {
      try {
        const { userId } = validated<z.infer<typeof UserIdParams>>(req, 'params');
        res.json({ data: await access.userEntitlements(req.auth!.user, userId) });
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.post(
    '/users/:userId/entitlements',
    ...authenticated,
    validate({ params: UserIdParams, body: EntitlementBody }),
    async (req, res) => {
      try {
        const { userId } = validated<z.infer<typeof UserIdParams>>(req, 'params');
        const body = validated<z.output<typeof EntitlementBody>>(req, 'body');
        const view = await access.grantEntitlement(
          req.auth!.user,
          userId,
          body,
          requestContext(req),
        );
        res.status(201).json(view);
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.post(
    '/entitlements/:entitlementId/activate',
    ...authenticated,
    validate({ params: EntitlementIdParams, body: ReasonBody }),
    async (req, res) => {
      try {
        const { entitlementId } = validated<z.infer<typeof EntitlementIdParams>>(req, 'params');
        const { reason } = validated<z.infer<typeof ReasonBody>>(req, 'body');
        res.json(
          await access.activateEntitlement(
            req.auth!.user,
            entitlementId,
            reason,
            requestContext(req),
          ),
        );
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.post(
    '/entitlements/:entitlementId/revoke',
    ...authenticated,
    validate({ params: EntitlementIdParams, body: ReasonBody }),
    async (req, res) => {
      try {
        const { entitlementId } = validated<z.infer<typeof EntitlementIdParams>>(req, 'params');
        const { reason } = validated<z.infer<typeof ReasonBody>>(req, 'body');
        res.json(
          await access.revokeEntitlement(
            req.auth!.user,
            entitlementId,
            reason,
            requestContext(req),
          ),
        );
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  // ── Teacher: delegation ──
  router.get(
    '/course-creators',
    ...authenticated,
    validate({ query: DirectoryQuery }),
    async (req, res) => {
      try {
        const { q, limit } = validated<z.infer<typeof DirectoryQuery>>(req, 'query');
        res.json({ data: await access.courseCreatorDirectory(req.auth!.user, q, limit) });
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.get(
    '/courses/:courseId/creator-permissions',
    ...authenticated,
    validate({ params: CourseIdParams, query: IncludeRevokedQuery }),
    async (req, res) => {
      try {
        const { courseId } = validated<z.infer<typeof CourseIdParams>>(req, 'params');
        const { includeRevoked } = validated<z.infer<typeof IncludeRevokedQuery>>(req, 'query');
        res.json({
          data: await access.listCoursePermissions(
            req.auth!.user,
            courseId,
            includeRevoked === 'true',
          ),
        });
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.post(
    '/courses/:courseId/creator-permissions',
    ...authenticated,
    validate({ params: CourseIdParams, body: PermissionGrantBody }),
    async (req, res) => {
      try {
        const { courseId } = validated<z.infer<typeof CourseIdParams>>(req, 'params');
        const { creatorId, ...input } = validated<z.infer<typeof PermissionGrantBody>>(req, 'body');
        const view = await access.grantPermission(
          req.auth!.user,
          courseId,
          creatorId,
          input,
          requestContext(req),
        );
        res.status(201).json(view);
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.patch(
    '/creator-permissions/:permissionId',
    ...authenticated,
    validate({ params: PermissionIdParams, body: PermissionUpdateBody }),
    async (req, res) => {
      try {
        const { permissionId } = validated<z.infer<typeof PermissionIdParams>>(req, 'params');
        const input = validated<z.infer<typeof PermissionUpdateBody>>(req, 'body');
        res.json(
          await access.updatePermission(req.auth!.user, permissionId, input, requestContext(req)),
        );
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  router.post(
    '/creator-permissions/:permissionId/revoke',
    ...authenticated,
    validate({ params: PermissionIdParams, body: ReasonBody }),
    async (req, res) => {
      try {
        const { permissionId } = validated<z.infer<typeof PermissionIdParams>>(req, 'params');
        const { reason } = validated<z.infer<typeof ReasonBody>>(req, 'body');
        res.json(
          await access.revokePermission(req.auth!.user, permissionId, reason, requestContext(req)),
        );
      } catch (err) {
        rethrowAccessError(err);
      }
    },
  );

  return router;
}
