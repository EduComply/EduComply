/**
 * Teacher → Course Creator delegation rules (pure). Validates the requested scope against the
 * modules that actually exist, so a grant can never be empty, ambiguous, cross-course or
 * cross-version. The database enforces the same rules again (composite foreign keys,
 * CHECK constraints and triggers).
 */
import type { ScopeType } from './policies.js';

export interface DelegationFlags {
  canView: boolean;
  canEditVideos: boolean;
  canEditQuizzes: boolean;
  canSubmit: boolean;
}

export interface DelegationRequest extends DelegationFlags {
  scopeType: ScopeType;
  courseVersionId?: string | null | undefined;
  moduleIds?: readonly string[] | undefined;
}

/** Module as loaded for validation: always looked up by id *within the course*. */
export interface ModuleOfCourse {
  id: string;
  courseVersionId: string;
}

export type DelegationError =
  | 'VIEW_REQUIRED'
  | 'MODULES_NOT_ALLOWED'
  | 'VERSION_NOT_ALLOWED'
  | 'MODULES_REQUIRED'
  | 'VERSION_REQUIRED'
  | 'DUPLICATE_MODULES'
  | 'MODULE_NOT_IN_COURSE'
  | 'MODULE_NOT_IN_VERSION'
  | 'VERSION_NOT_IN_COURSE';

export type NormalisedScope =
  | { scopeType: 'ENTIRE_COURSE'; courseVersionId: null; moduleIds: [] }
  | { scopeType: 'SELECTED_MODULES'; courseVersionId: string; moduleIds: string[] };

/**
 * @param versionIdsOfCourse ids of every version of the course
 * @param modulesOfCourse the requested modules that were found in the course (any version)
 */
export function validateDelegation(
  request: DelegationRequest,
  versionIdsOfCourse: readonly string[],
  modulesOfCourse: readonly ModuleOfCourse[],
): { ok: true; scope: NormalisedScope } | { ok: false; error: DelegationError } {
  // Every grant includes view: editing or submitting content without seeing it is meaningless.
  if (!request.canView) return { ok: false, error: 'VIEW_REQUIRED' };

  const moduleIds = request.moduleIds ?? [];
  if (request.scopeType === 'ENTIRE_COURSE') {
    if (moduleIds.length > 0) return { ok: false, error: 'MODULES_NOT_ALLOWED' };
    if (request.courseVersionId) return { ok: false, error: 'VERSION_NOT_ALLOWED' };
    return {
      ok: true,
      scope: { scopeType: 'ENTIRE_COURSE', courseVersionId: null, moduleIds: [] },
    };
  }

  // SELECTED_MODULES: explicit version, at least one module, all of that version.
  if (!request.courseVersionId) return { ok: false, error: 'VERSION_REQUIRED' };
  if (moduleIds.length === 0) return { ok: false, error: 'MODULES_REQUIRED' };
  if (new Set(moduleIds).size !== moduleIds.length)
    return { ok: false, error: 'DUPLICATE_MODULES' };
  if (!versionIdsOfCourse.includes(request.courseVersionId)) {
    return { ok: false, error: 'VERSION_NOT_IN_COURSE' };
  }
  const found = new Map(modulesOfCourse.map((m) => [m.id, m]));
  for (const id of moduleIds) {
    const module = found.get(id);
    if (!module) return { ok: false, error: 'MODULE_NOT_IN_COURSE' };
    if (module.courseVersionId !== request.courseVersionId) {
      return { ok: false, error: 'MODULE_NOT_IN_VERSION' };
    }
  }
  return {
    ok: true,
    scope: {
      scopeType: 'SELECTED_MODULES',
      courseVersionId: request.courseVersionId,
      moduleIds: [...moduleIds],
    },
  };
}

/** Human-readable explanation for the 422 INVALID_SCOPE problem. */
export const DELEGATION_ERROR_TEXT: Record<DelegationError, string> = {
  VIEW_REQUIRED: 'Every grant must include viewing the assigned content.',
  MODULES_NOT_ALLOWED: 'An entire-course grant cannot list modules.',
  VERSION_NOT_ALLOWED: 'An entire-course grant covers every version; do not name one.',
  MODULES_REQUIRED: 'Select at least one module.',
  VERSION_REQUIRED: 'A selected-modules grant must name the course version of the modules.',
  DUPLICATE_MODULES: 'A module is listed more than once.',
  MODULE_NOT_IN_COURSE: 'A selected module does not belong to this course.',
  MODULE_NOT_IN_VERSION: 'All selected modules must belong to the named course version.',
  VERSION_NOT_IN_COURSE: 'The course version does not belong to this course.',
};
