import type { PrismaClient } from '@prisma/client';
import type { Owner } from '@poolmaster/shared/db';
import type { ClientFor, TransactionClientFor } from '../../packages/core-api/src/composition/model-owners';
import { unitOfWorkClient, type AppDatabase } from '../../packages/core-api/src/core/unit-of-work';
import { ROUTE_UNIT_OF_WORK } from './system-config';

/**
 * Hands a partial Prisma double to a constructor that takes a `PrismaClient` (#345 Phase 2 PR 2).
 *
 * A service that still reads Prisma directly needs a `PrismaClient`, and a test double is
 * only ever the two or three delegates that service touches. The old idiom was
 * `return { user: { findUnique: jest.fn() } } as any` in the factory — which made the
 * DOUBLE `any` too, so every `prisma.user.findUnique.mockResolvedValue(...)` in the test
 * was an untyped call.
 *
 * Keep the factory's object literal uncast, so the test reads its delegates as the
 * `jest.Mock`s they are rather than as `any`, and cross into `PrismaClient` here, once, at
 * the adapters:
 *
 *     const prisma = createPrismaMock();
 *     prisma.league.findUnique.mockResolvedValue(row);   // a jest.Mock, not `any`
 *     const owners = buildOwners(asAppClient(prisma), { tuning: TEST_TUNING, leagueMembershipCache });
 *
 * What this does NOT check: a bare `jest.fn()` delegate is still `jest.Mock<any, any>`, so
 * `mockResolvedValue(row)` says nothing about `row`. The parameter type rejects a double
 * none of whose keys is a `PrismaClient` delegate (TypeScript's weak-type check), but not a
 * single misspelt key alongside correct ones.
 *
 * This is the one assertion a partial Prisma double needs; it is not a licence to cast a
 * port double. Ports have whole-interface fakes in `repo-fakes.ts` and need no cast at all.
 */
export function asPrismaClient(double: { [K in keyof PrismaClient]?: unknown }): PrismaClient {
  return double as PrismaClient;
}

/**
 * A partial Prisma double as the app's client (#3697), for a unit test that builds a real adapter
 * over it. It is made as the API makes its own, so it refuses a write outside a unit of work: a
 * test of a write gives the double `withUnitOfWork` and opens one (`insideUnitOfWork`,
 * `viaJobUnitOfWork`).
 */
export function asAppClient(double: { [K in keyof PrismaClient]?: unknown }): AppDatabase {
  return unitOfWorkClient(asPrismaClient(double), ROUTE_UNIT_OF_WORK);
}

/**
 * A partial Prisma double as one owner's client (`ClientFor`, #3975), for a unit test that builds
 * that owner's adapter over it. A key that is not one of the owner's tables does not compile. It
 * is the double itself, so a write runs outside a unit of work: what the test then proves is the
 * statement and its answer, never the transaction.
 */
export function asOwnerClient<O extends Owner>(double: { [K in keyof ClientFor<O>]?: unknown }): ClientFor<O> {
  return double as ClientFor<O>;
}

/**
 * A test's own transaction as one owner's adapter code takes it: what `clientFor` narrows in the
 * composition root, for a test that calls an adapter's helper on rows it set up itself.
 */
export function asOwnerTransaction<O extends Owner>(tx: { [K in keyof TransactionClientFor<O>]?: unknown }): TransactionClientFor<O> {
  return tx as TransactionClientFor<O>;
}
