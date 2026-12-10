import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '../../src/generated/prisma/client.js';
import { getPrisma } from '../../src/shared/infrastructure/database/prisma.js';

class RollbackSignal extends Error {
  constructor() {
    super('rollback');
  }
}

/**
 * Runs `fn` inside an interactive transaction and always rolls it back,
 * so tests never leave data behind or touch existing records.
 */
export async function inRollback(
  fn: (tx: Prisma.TransactionClient) => Promise<void>,
  timeoutMs = 25_000,
): Promise<void> {
  try {
    await getPrisma().$transaction(
      async (tx) => {
        await fn(tx);
        throw new RollbackSignal();
      },
      { timeout: timeoutMs, maxWait: 15_000 },
    );
  } catch (err) {
    if (!(err instanceof RollbackSignal)) throw err;
  }
}

/**
 * Runs a statement that is EXPECTED to violate a constraint and returns the error. PostgreSQL
 * aborts the whole transaction after any error (SQLSTATE 25P02 on the next statement), so the
 * attempt runs inside a SAVEPOINT that is rolled back, and the test can continue afterwards.
 */
export async function expectDbError(
  tx: Prisma.TransactionClient,
  attempt: () => Promise<unknown>,
): Promise<unknown> {
  await tx.$executeRawUnsafe('SAVEPOINT expect_db_error');
  try {
    await attempt();
  } catch (err) {
    await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT expect_db_error');
    return err;
  }
  await tx.$executeRawUnsafe('RELEASE SAVEPOINT expect_db_error');
  throw new Error('Expected the database to reject the statement, but it succeeded.');
}

/** Unique, clearly-synthetic identifiers for test records. */
export function testIds() {
  const tag = randomUUID().slice(0, 8);
  return {
    email: `test+${tag}@educomply.invalid`,
    issuer: `https://idp.test.invalid/${tag}`,
    subject: `sub-${tag}`,
    institutionalId: `T-${tag}`,
  };
}

/**
 * Wraps a transaction client so code that opens its own `$transaction` runs inside the
 * surrounding test transaction instead (and is therefore rolled back too).
 */
export function asClient(tx: unknown): PrismaClient {
  return new Proxy(tx as object, {
    get(target, prop, receiver) {
      if (prop === '$transaction') {
        return (fn: (t: unknown) => Promise<unknown>) => fn(target);
      }
      return Reflect.get(target, prop, receiver);
    },
  }) as PrismaClient;
}
