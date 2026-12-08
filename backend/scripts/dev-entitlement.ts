/**
 * DEVELOPMENT-ONLY: give a local Teacher or Course Creator an ACTIVE course creation
 * entitlement (source DEVELOPMENT_FIXTURE — not a payment, not an Admin authorization). Audited.
 *
 * Runs only when BOTH hold:
 *   1. NODE_ENV is not "production", and
 *   2. the target database itself is marked "development" or "test"
 *      (`npm run db:set-environment`). Every database starts as "production", including the
 *      shared Neon database, so this tool cannot write there by accident. The database
 *      trigger enforces the same rule, so even a modified copy of this script cannot.
 *
 *   npm run db:dev-entitlement -- --email teacher1@educomply.test [--publish] [--days 30] --reason "local testing"
 */
import { userInfo } from 'node:os';
import { parseArgs } from 'node:util';

// Checked before any application module loads: config/env.ts validates production settings
// on import, which would otherwise crash instead of refusing clearly.
if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to run: development fixtures are disabled when NODE_ENV=production.');
  process.exit(1);
}

const { values } = parseArgs({
  options: {
    email: { type: 'string' },
    publish: { type: 'boolean', default: false },
    days: { type: 'string' },
    reason: { type: 'string' },
  },
});
if (!values.email || !values.reason || values.reason.trim().length < 5) {
  console.error(
    'Usage: npm run db:dev-entitlement -- --email <email> [--publish] [--days <n>] --reason "<why, 5+ chars>"',
  );
  process.exit(1);
}
const days = values.days ? Number.parseInt(values.days, 10) : null;
if (days !== null && (!Number.isInteger(days) || days < 1)) {
  console.error('--days must be a positive whole number.');
  process.exit(1);
}

const { env } = await import('../src/config/env.js');
const { AccessError } = await import('../src/modules/access/application/errors.js');
const { createDevelopmentEntitlement } =
  await import('../src/modules/access/application/devFixtures.js');
const { systemClock } = await import('../src/modules/access/application/ports.js');
const { PrismaAccessStore } =
  await import('../src/modules/access/infrastructure/prismaAccessStore.js');
const { findUserByEmail } = await import('../src/modules/users/infrastructure/userRepository.js');
const { databaseErrorCode } = await import('../src/shared/infrastructure/database/errors.js');
const { FIXTURE_ENVIRONMENTS, readDeploymentEnvironment } =
  await import('../src/shared/infrastructure/database/deploymentEnvironment.js');
const { disconnectPrisma, getPrisma } =
  await import('../src/shared/infrastructure/database/prisma.js');

try {
  const marker = await readDeploymentEnvironment(getPrisma());
  if (!FIXTURE_ENVIRONMENTS.includes(marker)) {
    console.error(
      `Refusing to run: this database is marked "${marker}". Development fixtures need a ` +
        'database marked "development" or "test" (npm run db:set-environment). On a shared ' +
        'database, ask an Admin to authorize access in the Admin portal instead.',
    );
    process.exitCode = 1;
  } else {
    const user = await findUserByEmail(getPrisma(), values.email);
    if (!user) {
      console.error('No user with that email exists (sign in once first).');
      process.exitCode = 1;
    } else {
      const entitlement = await createDevelopmentEntitlement(
        new PrismaAccessStore(getPrisma),
        systemClock,
        {
          nodeEnv: env.NODE_ENV,
          userId: user.id,
          canPublishCourse: values.publish ?? false,
          days,
          operator: `cli:${userInfo().username}`,
          reason: values.reason.trim(),
        },
      );
      console.log(
        `Development entitlement ${entitlement.id} is ACTIVE for ${user.role.name} ${user.id} ` +
          `(create${entitlement.canPublishCourse ? ' + publish' : ''}, expires ${entitlement.expiresAt?.toISOString() ?? 'never'}). Audited.`,
      );
    }
  }
} catch (err) {
  if (err instanceof AccessError) console.error(`Not granted (${err.code}): ${err.message}`);
  else console.error(`Failed (${databaseErrorCode(err) ?? (err as Error).name}).`);
  process.exitCode = 1;
} finally {
  await disconnectPrisma();
}
