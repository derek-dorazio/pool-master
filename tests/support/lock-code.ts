import type { PrismaClient } from '@prisma/client';
import { DueRowClaims } from '../../packages/core-api/src/adapters/due-row-claims';
import { RowLocks } from '../../packages/core-api/src/adapters/row-locks';
import type { Guarded } from '../../packages/core-api/src/core/unit-of-work';

/** The row locks over `client`, for a test that builds one repository itself (#3154). */
export function rowLocksOver(client: Pick<PrismaClient, '$queryRaw' | '$executeRaw'> & Guarded): RowLocks {
  return new RowLocks(client);
}

/** The due-row claims over `client`, for a test that builds a job or email repository itself (#3154). */
export function dueRowClaimsOver(client: Pick<PrismaClient, '$queryRaw'> & Guarded): DueRowClaims {
  return new DueRowClaims(client);
}
