/**
 * The player tier set adapter (#2030) over a Prisma double: what it asks for nothing, how it
 * shapes the field's player rows, and how a write that lost the race to another writer answers.
 * The writes themselves, and the key that keeps a player valuation out of a team tier, are proved
 * against Postgres in player-tier-sets.integration.ts.
 */
import { expect } from '@jest/globals';
import { Prisma } from '@prisma/client';
import { SeasonSlotStatus } from '@poolmaster/shared/domain';
import { PrismaPlayerTierSetRepository } from '../../../packages/core-api/src/adapters/prisma-player-tier-set-repository';
import { asOwnerClient } from '../../support/prisma-double';

const SLOT = { id: 'slot-1', sportEventId: 'event-1', seasonSlotId: 'season-slot-1', slotDefinitionId: 'definition-1', seasonSlotStatus: SeasonSlotStatus.SCHEDULED, holdsTierSet: false, isTierSetSlot: false, holdsPlayerSet: true, tierSettings: null, salaryCap: null };

/** No write here starts a job. */
const NO_JOBS = { enqueueAll: jest.fn().mockResolvedValue([]) };

function failingWrite(error: Error) {
  return new PrismaPlayerTierSetRepository(asOwnerClient<'events'>({ $transaction: jest.fn().mockRejectedValue(error) }), NO_JOBS);
}

describe('PrismaPlayerTierSetRepository', () => {
  it('asks the database nothing for no slots', async () => {
    const findMany = jest.fn();
    const repository = new PrismaPlayerTierSetRepository(asOwnerClient<'events'>({ sportEventSlotTier: { findMany } }), NO_JOBS);

    expect(await repository.findBuiltSlotIds([])).toEqual(new Set());
    expect(findMany).not.toHaveBeenCalled();
  });

  it('answers each player row with its team row, leaving out a row that names no team', async () => {
    const findMany = jest.fn().mockResolvedValue([
      { id: 'row-a', participantId: 'a', teamSportEventParticipantId: 'team-1' },
      { id: 'row-b', participantId: 'b', teamSportEventParticipantId: null },
    ]);
    const repository = new PrismaPlayerTierSetRepository(asOwnerClient<'events'>({ sportEventParticipant: { findMany } }), NO_JOBS);

    expect(await repository.findActivePlayerRows('event-1')).toEqual([{ sportEventParticipantId: 'row-a', participantId: 'a', teamSportEventParticipantId: 'team-1' }]);
  });

  it('writes the slot\'s player tiers, then each player\'s valuation in its tier by number, a player in none left out of every tier', async () => {
    const valuations = jest.fn();
    const tx = {
      // The unit of work the write opens sets its lock limit on the transaction first.
      $queryRaw: jest.fn().mockResolvedValue([]),
      sportEventSlotTier: { createMany: jest.fn(), findMany: jest.fn().mockResolvedValue([{ id: 'tier-id-1', tierNumber: 1 }]) },
      sportEventSlotParticipantValuation: { createMany: valuations },
    };
    const repository = new PrismaPlayerTierSetRepository(asOwnerClient<'events'>({ $transaction: jest.fn(async (write: (client: typeof tx) => Promise<unknown>) => write(tx)) }), NO_JOBS);

    expect(await repository.writeSet({
      slot: SLOT,
      tiers: [{ tierKey: 'tier-1', tierNumber: 1 }],
      placements: [
        { sportEventParticipantId: 'row-a', tierNumber: 1, tierOrderIndex: 1, source: 'AUTO_RATING' },
        { sportEventParticipantId: 'row-b', tierNumber: null, tierOrderIndex: 2, source: 'AUTO_RATING' },
      ],
      jobs: [],
    })).toBe(true);
    expect(valuations).toHaveBeenCalledWith({ data: [
      expect.objectContaining({ sportEventParticipantId: 'row-a', setKind: 'PLAYER', sportEventSlotTierId: 'tier-id-1', tierOrderIndex: 1 }),
      expect.objectContaining({ sportEventParticipantId: 'row-b', setKind: 'PLAYER', sportEventSlotTierId: null, tierOrderIndex: 2 }),
    ] });
  });

  it('answers false when another writer stored the slot\'s set first (a unique key refused the tiers), and throws any other failure', async () => {
    const taken = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' });
    const input = { slot: SLOT, tiers: [{ tierKey: 'tier-1', tierNumber: 1 }], placements: [], jobs: [] };

    expect(await failingWrite(taken).writeSet(input)).toBe(false);
    await expect(failingWrite(new Error('connection lost')).writeSet(input)).rejects.toThrow('connection lost');
  });
});
