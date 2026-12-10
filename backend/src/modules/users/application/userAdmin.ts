import type { AuthUser, RequestContext } from '../../auth/application/ports.js';
import type { RoleName, StoredRoleName } from '../domain/roles.js';

export interface UserListQuery {
  q?: string;
  role?: StoredRoleName;
  /** Account status filter. */
  status?: 'active' | 'inactive';
  limit: number;
  cursor?: string;
}

export interface Page<T> {
  data: T[];
  page: { nextCursor: string | null; limit: number };
}

export interface ChangeRoleInput {
  actor: AuthUser;
  userId: string;
  /** Only the four assignable roles; legacy roles can never be granted. */
  role: RoleName;
  reason: string;
  ctx: RequestContext;
}

export interface ChangeStatusInput {
  actor: AuthUser;
  userId: string;
  isActive: boolean;
  reason: string;
  ctx: RequestContext;
}

export type UserAdminErrorReason =
  | 'NOT_FOUND'
  | 'SELF_CHANGE'
  | 'SELF_DEACTIVATION'
  | 'LAST_ADMIN'
  | 'LAST_ADMIN_DEACTIVATION'
  | 'INACTIVE_USER';

/** @deprecated kept for source compatibility; use UserAdminErrorReason. */
export type ChangeRoleError = UserAdminErrorReason;

export class UserAdminError extends Error {
  constructor(public readonly reason: UserAdminErrorReason) {
    super(reason);
    this.name = 'UserAdminError';
  }
}

/**
 * Port for administrator user management (Prisma in the app, in-memory in tests).
 *
 * Invariants every implementation must keep:
 * - an administrator cannot change their own role or deactivate themselves;
 * - the last ACTIVE administrator can be neither demoted nor deactivated, also under
 *   concurrent requests (the Prisma adapter locks the active ADMIN rows FOR UPDATE);
 * - the change and its audit event are written in one transaction;
 * - leaving the TEACHER or COURSE_CREATOR role never leaves usable
 *   course-authoring access behind (see the Phase 2 access revocation hook).
 */
export interface UserAdminService {
  list(query: UserListQuery): Promise<Page<AuthUser>>;
  get(userId: string): Promise<AuthUser | null>;
  /** Changes the user's single role and writes an audit event in the same transaction. */
  changeRole(input: ChangeRoleInput): Promise<AuthUser>;
  /** Activates or deactivates the account (audited). Idempotent for an unchanged status. */
  changeStatus(input: ChangeStatusInput): Promise<AuthUser>;
}
