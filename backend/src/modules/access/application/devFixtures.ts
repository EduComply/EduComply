/**
 * Development and test activation of entitlements — the payment module does not exist yet, so
 * local Teachers / Course Creators need a controlled way to get course creation rights.
 *
 * This is NOT reachable over HTTP. It is a trusted CLI procedure (`npm run db:dev-entitlement`)
 * that refuses to run in production, records source DEVELOPMENT_FIXTURE (never a payment and
 * never an Admin authorization) and writes audit events in the same transaction.
 */
import type { RequestContext } from '../../auth/application/ports.js';
import { isEntitlementEligibleRole, type EntitlementRecord } from '../domain/entitlements.js';
import { activatePending } from './accessService.js';
import { AccessError } from './errors.js';
import type { AccessStore, Clock } from './ports.js';

export class DevelopmentFixturesDisabled extends Error {
  constructor() {
    super('Development entitlement fixtures are disabled in production (NODE_ENV=production).');
    this.name = 'DevelopmentFixturesDisabled';
  }
}

/** Throws in production. Anything else (development, test) is allowed. */
export function assertDevelopmentFixturesAllowed(nodeEnv: string | undefined): void {
  if (nodeEnv === 'production') throw new DevelopmentFixturesDisabled();
}

export async function createDevelopmentEntitlement(
  store: AccessStore,
  clock: Clock,
  input: {
    nodeEnv: string | undefined;
    userId: string;
    canPublishCourse: boolean;
    days: number | null;
    operator: string;
    reason: string;
  },
  ctx: RequestContext = {},
): Promise<EntitlementRecord> {
  assertDevelopmentFixturesAllowed(input.nodeEnv);
  const now = clock.now();
  return store.transaction(async (tx) => {
    const holder = await tx.lockUser(input.userId);
    if (!holder) throw new AccessError(404, 'NOT_FOUND', 'User not found.');
    if (!isEntitlementEligibleRole(holder.role)) {
      throw new AccessError(
        422,
        'ENTITLEMENT_NOT_ELIGIBLE',
        'Grant TEACHER or COURSE_CREATOR first.',
      );
    }
    if (
      (await tx.listEntitlements(holder.id)).some(
        (e) => e.status === 'PENDING' || e.status === 'ACTIVE',
      )
    ) {
      throw new AccessError(409, 'ENTITLEMENT_EXISTS', 'The user already has an open entitlement.');
    }
    const pending = await tx.insertEntitlement({
      userId: holder.id,
      grantedById: null,
      source: 'DEVELOPMENT_FIXTURE',
      canCreateCourse: true,
      canPublishCourse: input.canPublishCourse,
      status: 'PENDING',
      validFrom: now,
      expiresAt: input.days ? new Date(now.getTime() + input.days * 86_400_000) : null,
      grantReason: input.reason,
      activatedAt: null,
      activatedById: null,
    });
    await tx.audit({
      action: 'entitlement.granted',
      actorId: null,
      targetType: 'entitlement',
      targetId: pending.id,
      reason: input.reason,
      metadata: { userId: holder.id, source: 'DEVELOPMENT_FIXTURE', operator: input.operator },
      ...ctx,
    });
    return activatePending(
      tx,
      pending.id,
      { kind: 'DEVELOPMENT_FIXTURE', operator: input.operator, reason: input.reason },
      clock,
      ctx,
    );
  });
}
