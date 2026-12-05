/**
 * DEVELOPMENT-ONLY: give a local Teacher or Course Creator an ACTIVE course creation
 * entitlement (source DEVELOPMENT_FIXTURE — not a payment, not an Admin authorization).
 * Refuses to run when NODE_ENV=production. Audited.
 *
 *   npm run db:dev-entitlement -- --email teacher1@educomply.test [--publish] [--days 30] --reason "local testing"
 */
import { userInfo } from 'node:os';
import { parseArgs } from 'node:util';
import { env } from '../src/config/env.js';
import { AccessError } from '../src/modules/access/application/errors.js';
import {
  assertDevelopmentFixturesAllowed,
  createDevelopmentEntitlement,
} from '../src/modules/access/application/devFixtures.js';
import { systemClock } from '../src/modules/access/application/ports.js';
import { PrismaAccessStore } from '../src/modules/access/infrastructure/prismaAccessStore.js';
import { findUserByEmail } from '../src/modules/users/infrastructure/userRepository.js';
import { databaseErrorCode } from '../src/shared/infrastructure/database/errors.js';
import { disconnectPrisma, getPrisma } from '../src/shared/infrastructure/database/prisma.js';

try {
  assertDevelopmentFixturesAllowed(env.NODE_ENV);
} catch (err) {
  console.error(`Refusing to run: ${(err as Error).message}`);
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

try {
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
} catch (err) {
  if (err instanceof AccessError) console.error(`Not granted (${err.code}): ${err.message}`);
  else console.error(`Failed (${databaseErrorCode(err) ?? (err as Error).name}).`);
  process.exitCode = 1;
} finally {
  await disconnectPrisma();
}
