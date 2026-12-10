/**
 * Marks what the database behind DIRECT_URL / DATABASE_URL is used for (review fix F-02).
 * Every database starts as "production". Only a database marked "development" or "test"
 * accepts development-fixture entitlements (`npm run db:dev-entitlement`); only "test" runs
 * the committed-data concurrency tests in `npm run test:db`.
 *
 *   npm run db:set-environment -- --name test --confirm-host localhost --reason "CI database"
 *
 * Safeguards: you must retype the database host (--confirm-host), and a shared Neon host can
 * be marked non-production only with the explicit --allow-shared-host flag. The change and the
 * previous value are written to the audit log in the same transaction.
 */
import { userInfo } from 'node:os';
import { parseArgs } from 'node:util';

if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to run: db:set-environment is an operator tool (NODE_ENV=production).');
  process.exit(1);
}

const { values } = parseArgs({
  options: {
    name: { type: 'string' },
    'confirm-host': { type: 'string' },
    reason: { type: 'string' },
    'allow-shared-host': { type: 'boolean', default: false },
  },
});
const usage =
  'Usage: npm run db:set-environment -- --name <development|test|production> --confirm-host <database host> --reason "<why>" [--allow-shared-host]';

const { env } = await import('../src/config/env.js');
const { AuditAction } = await import('../src/modules/audit/domain/auditActions.js');
const { recordAuditEvent } = await import('../src/modules/audit/infrastructure/auditRepository.js');
const { databaseErrorCode } = await import('../src/shared/infrastructure/database/errors.js');
const {
  databaseHost,
  isDeploymentEnvironmentName,
  isSharedDatabaseHost,
  readDeploymentEnvironment,
} = await import('../src/shared/infrastructure/database/deploymentEnvironment.js');
const { disconnectPrisma, getPrisma } =
  await import('../src/shared/infrastructure/database/prisma.js');

const name = values.name?.toLowerCase();
const reason = values.reason?.trim();
if (
  !name ||
  !isDeploymentEnvironmentName(name) ||
  !values['confirm-host'] ||
  !reason ||
  reason.length < 5
) {
  console.error(usage);
  process.exit(1);
}
const host = databaseHost(env.DIRECT_URL ?? env.DATABASE_URL);
if (!host) {
  console.error('DATABASE_URL / DIRECT_URL is not set or is not a valid URL.');
  process.exit(1);
}
if (values['confirm-host'].toLowerCase() !== host) {
  console.error(`Refusing: --confirm-host does not match the configured database host (${host}).`);
  process.exit(1);
}
if (name !== 'production' && isSharedDatabaseHost(host) && !values['allow-shared-host']) {
  console.error(
    `Refusing: ${host} is a shared Neon database. Marking it "${name}" would allow development ` +
      'fixtures on shared data. Pass --allow-shared-host only for a Neon branch used by you alone.',
  );
  process.exit(1);
}

try {
  const prisma = getPrisma();
  const previous = await readDeploymentEnvironment(prisma);
  if (previous === name) {
    console.log(`Database ${host} is already marked "${name}"; nothing changed.`);
  } else {
    await prisma.$transaction(async (tx) => {
      await tx.deploymentEnvironment.upsert({
        where: { id: 1 },
        create: { id: 1, name },
        update: { name, updatedAt: new Date() },
      });
      await recordAuditEvent(tx, {
        action: AuditAction.DeploymentEnvironmentChanged,
        actorId: null,
        targetType: 'deployment_environment',
        targetId: '1',
        reason,
        metadata: { from: previous, to: name, host, operator: `cli:${userInfo().username}` },
      });
    });
    console.log(`Database ${host} marked "${name}" (was "${previous}"). Audited.`);
  }
} catch (err) {
  console.error(`Failed (${databaseErrorCode(err) ?? (err as Error).name}).`);
  process.exitCode = 1;
} finally {
  await disconnectPrisma();
}
