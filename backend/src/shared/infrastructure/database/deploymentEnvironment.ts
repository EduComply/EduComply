import type { DbClient } from './prisma.js';

/**
 * What a database is used for, as recorded IN the database (table "deployment_environment",
 * migration 20261206000000). Unlike NODE_ENV — which describes the operator's shell, defaults
 * to "development" and says nothing about which database DATABASE_URL points at — this marker
 * travels with the data. It defaults to "production" (fail-safe).
 */
export const DEPLOYMENT_ENVIRONMENTS = ['development', 'test', 'production'] as const;
export type DeploymentEnvironmentName = (typeof DEPLOYMENT_ENVIRONMENTS)[number];

/** Environments in which development-fixture entitlements may be created. */
export const FIXTURE_ENVIRONMENTS: readonly DeploymentEnvironmentName[] = ['development', 'test'];

export function isDeploymentEnvironmentName(v: string): v is DeploymentEnvironmentName {
  return (DEPLOYMENT_ENVIRONMENTS as readonly string[]).includes(v);
}

/** Reads the marker; anything missing or unexpected counts as "production". */
export async function readDeploymentEnvironment(db: DbClient): Promise<DeploymentEnvironmentName> {
  const rows = await db.$queryRaw<Array<{ env: string | null }>>`
    SELECT "ec_deployment_environment"() AS env`;
  const value = rows[0]?.env ?? 'production';
  return isDeploymentEnvironmentName(value) ? value : 'production';
}

/** Host name of a PostgreSQL connection URL (never the credentials), or null if unparsable. */
export function databaseHost(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** Managed hosts that hold shared data (the team's Neon project). */
export function isSharedDatabaseHost(host: string | null): boolean {
  return !!host && host.endsWith('.neon.tech');
}
