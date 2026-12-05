/**
 * Access entitlements — payment-ready authorization to create and publish courses.
 * Pure domain rules (no Express, Prisma or Redis). Server time is always passed in.
 */
import type { StoredRoleName } from '../../users/domain/roles.js';

export const ENTITLEMENT_STATUSES = ['PENDING', 'ACTIVE', 'EXPIRED', 'REVOKED'] as const;
export type EntitlementStatus = (typeof ENTITLEMENT_STATUSES)[number];

/** Who or what activated an entitlement. A payment module will add PAYMENT_VERIFIED. */
export type EntitlementSource = 'ADMIN_AUTHORIZATION' | 'DEVELOPMENT_FIXTURE';

export interface EntitlementRecord {
  id: string;
  userId: string;
  status: EntitlementStatus;
  source: EntitlementSource;
  canCreateCourse: boolean;
  canPublishCourse: boolean;
  validFrom: Date;
  expiresAt: Date | null;
  grantedAt: Date;
  grantedById: string | null;
  grantReason: string | null;
  activatedAt: Date | null;
  activatedById: string | null;
  revokedAt: Date | null;
  revokedById: string | null;
  revocationReason: string | null;
}

/** Roles that can hold an entitlement (Teachers and Independent Course Creators pay). */
export const ENTITLEMENT_ROLES: readonly StoredRoleName[] = ['TEACHER', 'COURSE_CREATOR'];

export function isEntitlementEligibleRole(role: StoredRoleName): boolean {
  return ENTITLEMENT_ROLES.includes(role);
}

/** What the entitlement grants right now, or why it grants nothing. */
export type EntitlementState =
  | 'NONE'
  | 'PENDING'
  | 'NOT_YET_VALID'
  | 'ACTIVE'
  | 'EXPIRED'
  | 'REVOKED'
  | 'ACCOUNT_INACTIVE'
  | 'ROLE_NOT_ELIGIBLE';

export interface EffectiveEntitlement {
  state: EntitlementState;
  effective: boolean;
  canCreateCourse: boolean;
  canPublishCourse: boolean;
  entitlement: EntitlementRecord | null;
}

const NOTHING = { effective: false, canCreateCourse: false, canPublishCourse: false } as const;

/**
 * Evaluates a single entitlement at server time `now`. Never relies on a stored ACTIVE status
 * alone: the validity window and revocation are re-checked on every call, and the holder must
 * still be active with an eligible role.
 */
export function evaluateEntitlement(
  entitlement: EntitlementRecord | null,
  holder: { role: StoredRoleName; isActive: boolean },
  now: Date,
): EffectiveEntitlement {
  if (!entitlement) return { state: 'NONE', ...NOTHING, entitlement: null };
  const base = { ...NOTHING, entitlement };
  if (entitlement.status === 'REVOKED' || entitlement.revokedAt)
    return { state: 'REVOKED', ...base };
  if (entitlement.status === 'PENDING') return { state: 'PENDING', ...base };
  if (entitlement.status === 'EXPIRED') return { state: 'EXPIRED', ...base };
  if (entitlement.expiresAt && now.getTime() >= entitlement.expiresAt.getTime()) {
    return { state: 'EXPIRED', ...base };
  }
  if (now.getTime() < entitlement.validFrom.getTime()) return { state: 'NOT_YET_VALID', ...base };
  if (!holder.isActive) return { state: 'ACCOUNT_INACTIVE', ...base };
  if (!isEntitlementEligibleRole(holder.role)) return { state: 'ROLE_NOT_ELIGIBLE', ...base };
  return {
    state: 'ACTIVE',
    effective: true,
    canCreateCourse: entitlement.canCreateCourse,
    canPublishCourse: entitlement.canPublishCourse && entitlement.canCreateCourse,
    entitlement,
  };
}

/**
 * The entitlement that decides access: the open (PENDING or ACTIVE) one if any — the database
 * allows at most one — otherwise the most recent historical one (for status display).
 */
export function currentEntitlement(list: readonly EntitlementRecord[]): EntitlementRecord | null {
  const open = list.find((e) => e.status === 'PENDING' || e.status === 'ACTIVE');
  if (open) return open;
  return [...list].sort((a, b) => b.grantedAt.getTime() - a.grantedAt.getTime())[0] ?? null;
}

export function effectiveEntitlementOf(
  list: readonly EntitlementRecord[],
  holder: { role: StoredRoleName; isActive: boolean },
  now: Date,
): EffectiveEntitlement {
  return evaluateEntitlement(currentEntitlement(list), holder, now);
}

/** True when a stored ACTIVE entitlement has passed its expiry and should be marked EXPIRED. */
export function isDueForExpiry(entitlement: EntitlementRecord, now: Date): boolean {
  return (
    entitlement.status === 'ACTIVE' &&
    entitlement.expiresAt !== null &&
    now.getTime() >= entitlement.expiresAt.getTime()
  );
}

export type EntitlementInputError =
  'NOTHING_GRANTED' | 'PUBLISH_REQUIRES_CREATE' | 'EXPIRY_BEFORE_START' | 'EXPIRY_IN_PAST';

/** Validates the terms of a new entitlement. Returns null when they are acceptable. */
export function validateEntitlementTerms(
  input: {
    canCreateCourse: boolean;
    canPublishCourse: boolean;
    validFrom: Date;
    expiresAt: Date | null;
  },
  now: Date,
): EntitlementInputError | null {
  if (!input.canCreateCourse && !input.canPublishCourse) return 'NOTHING_GRANTED';
  if (input.canPublishCourse && !input.canCreateCourse) return 'PUBLISH_REQUIRES_CREATE';
  if (input.expiresAt && input.expiresAt.getTime() <= input.validFrom.getTime()) {
    return 'EXPIRY_BEFORE_START';
  }
  if (input.expiresAt && input.expiresAt.getTime() <= now.getTime()) return 'EXPIRY_IN_PAST';
  return null;
}
