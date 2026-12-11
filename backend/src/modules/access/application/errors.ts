import type { Decision, DenyReason } from '../domain/policies.js';

/**
 * Application error with an HTTP-agnostic status and a stable code; the presentation layer
 * maps it to an RFC 9457 problem. Plain fields (no parameter properties) so the use cases stay
 * framework-free.
 */
export class AccessError extends Error {
  readonly status: 403 | 404 | 409 | 422;
  readonly code: string;
  /** Optional list of what is wrong (e.g. publish blockers), returned as problem `errors`. */
  readonly errors: { path: string; message: string }[] | undefined;

  constructor(
    status: 403 | 404 | 409 | 422,
    code: string,
    message: string,
    errors?: { path: string; message: string }[],
  ) {
    super(message);
    this.name = 'AccessError';
    this.status = status;
    this.code = code;
    this.errors = errors;
  }
}

const DENY_TEXT: Record<DenyReason, string> = {
  ACCOUNT_INACTIVE: 'Your account is inactive.',
  ROLE_NOT_ALLOWED: 'Your role does not allow this action.',
  ENTITLEMENT_REQUIRED:
    'An active course creation entitlement is required. Contact an administrator.',
  PUBLISH_ENTITLEMENT_REQUIRED: 'An active entitlement that includes publishing is required.',
  OUT_OF_SCOPE: 'The requested resource was not found.',
  NOT_OWNER: 'Only the course owner can do this.',
  DELEGATE_NOT_PERMITTED: 'Your delegated permissions do not include this action.',
  INDEPENDENT_CREATOR_CANNOT_DELEGATE:
    'Independent Course Creators cannot delegate work to other creators.',
  COURSE_ARCHIVED: 'The course is archived and read-only.',
  COURSE_NOT_PUBLISHED: 'Learners can only be assigned to a published course.',
  MODULE_REQUIRED: 'A module must be specified for this action.',
};

/** Throws the matching error when the decision denies; 404s never explain why. */
export function enforce(
  decision: Decision,
): asserts decision is Extract<Decision, { allowed: true }> {
  if (decision.allowed) return;
  if (decision.status === 404) throw new AccessError(404, 'NOT_FOUND', DENY_TEXT.OUT_OF_SCOPE);
  const code =
    decision.reason === 'ENTITLEMENT_REQUIRED' || decision.reason === 'PUBLISH_ENTITLEMENT_REQUIRED'
      ? 'ENTITLEMENT_REQUIRED'
      : 'FORBIDDEN';
  throw new AccessError(403, code, DENY_TEXT[decision.reason]);
}

export const notFound = (what = 'The requested resource was not found.') =>
  new AccessError(404, 'NOT_FOUND', what);
