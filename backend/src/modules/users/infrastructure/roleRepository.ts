import type { Role } from '../../../generated/prisma/client.js';
import type { DbClient } from '../../../shared/infrastructure/database/prisma.js';
import {
  ALL_ROLE_NAMES,
  isLegacyRoleName,
  ROLE_DESCRIPTIONS,
  type StoredRoleName,
} from '../domain/roles.js';

export function findRoleByName(db: DbClient, name: StoredRoleName): Promise<Role | null> {
  return db.role.findUnique({ where: { name } });
}

export function listRoles(db: DbClient): Promise<Role[]> {
  return db.role.findMany({ orderBy: { id: 'asc' } });
}

/** Seed outcome per role name (legacy roles that do not exist are omitted). */
export interface SeedRolesResult {
  created: StoredRoleName[];
  updated: StoredRoleName[];
  unchanged: StoredRoleName[];
}

/**
 * Idempotently ensures the four primary roles exist with their current descriptions.
 * Legacy roles (REVIEWER) are never created, only re-described when an older database
 * already has them. Never deletes or renames roles and never touches users, so existing
 * role assignments and primary keys are preserved.
 */
export async function seedRoles(db: DbClient): Promise<SeedRolesResult> {
  const result: SeedRolesResult = { created: [], updated: [], unchanged: [] };
  for (const name of ALL_ROLE_NAMES) {
    const description = ROLE_DESCRIPTIONS[name];
    const existing = await db.role.findUnique({ where: { name } });
    if (!existing && isLegacyRoleName(name)) continue;
    if (!existing) {
      await db.role.upsert({ where: { name }, create: { name, description }, update: {} });
      result.created.push(name);
    } else if (existing.description !== description) {
      await db.role.update({ where: { name }, data: { description } });
      result.updated.push(name);
    } else {
      result.unchanged.push(name);
    }
  }
  return result;
}
