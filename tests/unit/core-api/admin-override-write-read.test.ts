import { AdminOverrideFact, AdminOverrideLockScope } from '@poolmaster/shared/domain';
import { PrismaAdminOverrideRepository } from '../../../packages/core-api/src/adapters/prisma-admin-override-repository';
import { PrismaScopeLocks } from '../../../packages/core-api/src/adapters/prisma-scope-locks';
import { asAppClient, asOwnerClient } from '../../support/prisma-double';
import { rowLocksOver } from '../../support/lock-code';

// A feed writer reads the standing overrides it obeys under the event's lock, in the transaction
// that writes (#3501). Outside a unit of work the lock would be released at once, so the read
// refuses before it takes the lock or reads a row: the admin's entry could otherwise land between.
describe('PrismaAdminOverrideRepository.standingOverridesToWrite — the read a feed write obeys', () => {
  it('refuses outside a unit of work, taking no lock and reading no override', async () => {
    const queryRaw = jest.fn(async () => [{ id: 'event-1' }]);
    const findMany = jest.fn(async () => []);
    const prisma = asAppClient({ $queryRaw: queryRaw, $executeRaw: jest.fn() });
    const overrides = new PrismaAdminOverrideRepository(asOwnerClient<'adminOverrides'>({ adminOverride: { findMany } }), new PrismaScopeLocks(rowLocksOver(prisma)));

    await expect(overrides.standingOverridesToWrite({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId: 'event-1' }, [AdminOverrideFact.GAME_KICKOFF]))
      .rejects.toThrow('A row lock was taken outside a unit of work');
    expect(queryRaw).not.toHaveBeenCalled();
    expect(findMany).not.toHaveBeenCalled();
  });
});
