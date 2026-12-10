/**
 * READ-ONLY report of accounts that still hold a legacy Sprint 1 role (REVIEWER).
 *
 * The four-role migration never promotes, demotes or deletes these accounts. Use this report
 * to agree with the client what each account should become, then change the role through the
 * audited Admin portal (or `npm run db:grant-role` in development). Nothing is modified here.
 *
 *   npm run db:legacy-roles
 */
import { LEGACY_ROLE_NAMES } from '../src/modules/users/domain/roles.js';
import { databaseErrorCode } from '../src/shared/infrastructure/database/errors.js';
import { disconnectPrisma, getPrisma } from '../src/shared/infrastructure/database/prisma.js';

try {
  const users = await getPrisma().user.findMany({
    where: { role: { name: { in: [...LEGACY_ROLE_NAMES] } } },
    include: { role: true },
    orderBy: { createdAt: 'asc' },
  });
  if (users.length === 0) {
    console.log(
      `No accounts hold a legacy role (${LEGACY_ROLE_NAMES.join(', ')}). Nothing to decide.`,
    );
  } else {
    console.log(`${users.length} account(s) hold a legacy role and need a client decision:`);
    for (const u of users) {
      console.log(
        `  ${u.id}  ${u.role.name.padEnd(9)} ${u.isActive ? 'active  ' : 'inactive'}  ${u.email}  last sign-in: ${u.lastLoginAt?.toISOString() ?? 'never'}`,
      );
    }
    console.log('Suggested mapping (requires confirmation): REVIEWER → ADMIN or LEARNER.');
  }
} catch (err) {
  console.error(`Report failed (${databaseErrorCode(err) ?? (err as Error).name}).`);
  process.exitCode = 1;
} finally {
  await disconnectPrisma();
}
