/**
 * Row snapshots for `[leaves-others]` repository tests (rules/testing-rules.md §9C *A filtered
 * write leaves other rows alone*): a test seeds a neighbouring row the write must not touch, takes
 * its snapshot, runs the write on its own row, and asserts the neighbour's snapshot is the same.
 * Each snapshot reads the stored rows whole, `updatedAt` included, so any write to them shows.
 */
import { getPrisma } from './helpers';

const byId = { id: 'asc' } as const;

/** Every stored row of a sport event: the event, its slots, field, rounds, matches, Games, results, periods, standings, tiers and valuations. */
export async function eventRows(sportEventId: string) {
  const prisma = getPrisma();
  const where = { sportEventId };
  const [event, slots, participants, standings, rounds, matches, sides, games, results, periods, tiers, valuations, gameMappings] = await Promise.all([
    prisma.sportEvent.findUnique({ where: { id: sportEventId } }),
    prisma.sportEventSlot.findMany({ where, orderBy: byId }),
    prisma.sportEventParticipant.findMany({ where, orderBy: byId }),
    prisma.sportEventParticipantStanding.findMany({ where: { sportEventParticipant: where }, orderBy: byId }),
    prisma.sportEventRound.findMany({ where, orderBy: byId }),
    prisma.sportEventRoundMatch.findMany({ where, orderBy: byId }),
    prisma.sportEventRoundMatchSide.findMany({ where, orderBy: byId }),
    prisma.sportEventRoundMatchGame.findMany({ where, orderBy: byId }),
    prisma.sportEventRoundMatchGameSideResult.findMany({ where: { game: where }, orderBy: byId }),
    prisma.sportEventRoundMatchGameSideResultPeriodScore.findMany({ where: { sideResult: { game: where } }, orderBy: byId }),
    prisma.sportEventSlotTier.findMany({ where: { slot: where }, orderBy: byId }),
    prisma.sportEventSlotParticipantValuation.findMany({ where, orderBy: byId }),
    prisma.sportEventRoundMatchGameProviderMapping.findMany({ where: { game: where }, orderBy: byId }),
  ]);
  return { event, slots, participants, standings, rounds, matches, sides, games, results, periods, tiers, valuations, gameMappings };
}
