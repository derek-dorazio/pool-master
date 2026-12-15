import type { PrismaClient } from '@prisma/client';
import { DueRowClaims } from '../../packages/core-api/src/adapters/due-row-claims';
import { RowLocks } from '../../packages/core-api/src/adapters/row-locks';

/** The row locks over `client`, for a test that builds one repository itself (#3154). */
export function rowLocksOver(client: Pick<PrismaClient, '$queryRaw' | '$executeRaw'>): RowLocks {
  return new RowLocks(client);
}

/** The due-row claims over `client`, for a test that builds a job or email repository itself (#3154). */
export function dueRowClaimsOver(client: Pick<PrismaClient, '$queryRaw'>): DueRowClaims {
  return new DueRowClaims(client);
}
