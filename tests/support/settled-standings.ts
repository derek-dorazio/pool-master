/**
 * Settled places, as a read's input: written through the writers settlement itself calls (the
 * frozen entry standings, the per-slot standings, the squads' finishes), with the places the test
 * names. A test whose subject is settlement settles the contest instead (`finishSlotsAndSettle`).
 *
 * Test code only.
 */
import type { PrismaClient } from '@prisma/client';
import { RosterPickPool, type ContestEntrySlotStandingWrite, type ContestEntryStandingWrite, type SettledRosterPicks } from '@poolmaster/shared/db';
import { RosterPickResult, type ContestSquadFinish } from '@poolmaster/shared/domain';
import { adaptersOver, ownersOver, seedUnit } from './adapters-over';

/** An entry's settled place; the rest of its frozen standing defaults to a settled board's. */
export type SettledPlace = Pick<ContestEntryStandingWrite, 'contestEntryId' | 'position'> & Partial<Omit<ContestEntryStandingWrite, 'contestId' | 'contestEntryId' | 'position' | 'survivor' | 'bracket'>>;

/** An entry's settled place in one slot; a roster contest's names its pick results too, which its settled board reads. */
export type SettledSlotPlace = SettledPlace & Partial<Pick<ContestEntrySlotStandingWrite, 'rosterPicks'>>;

/**
 * An entry's saved pick results in one event, adding up to `totalScore`: the first `counted` picks
 * count, the first of them carrying the total, and the rest are dropped at 0.
 */
export function settledEventPicks(pickIds: readonly string[], { counted, totalScore }: { counted: number; totalScore: number }): SettledRosterPicks {
  return {
    pool: RosterPickPool.EVENT_FIELD,
    picks: pickIds.map((pickId, index) => ({ pickId, result: index < counted ? RosterPickResult.COUNTED : RosterPickResult.DROPPED, scoredValue: index === 0 ? totalScore : 0 })),
  };
}

function standingOf(contestId: string, place: SettledPlace): Omit<ContestEntryStandingWrite, 'survivor' | 'bracket'> {
  return {
    contestId,
    displayPosition: place.position === null ? null : String(place.position),
    scoredPickCount: 0,
    correctPickCount: null,
    asOf: null,
    settledAt: new Date(),
    totalScore: null,
    ...place,
  };
}

/** Writes the entries' frozen contest standings, as settlement writes them (`ContestEntryStandingRepository.upsertMany`). */
export async function writeSettledStandings(prisma: PrismaClient, contestId: string, places: readonly SettledPlace[]): Promise<void> {
  await seedUnit(prisma, async () => adaptersOver(prisma).contestEntryStandings.upsertMany(contestId, places.map((place) => ({ ...standingOf(contestId, place), survivor: null, bracket: null }))));
}

/**
 * Writes the entries' frozen standings in one covered slot, as settlement writes a slot's
 * (`ContestEntrySlotStandingRepository.upsertMany`): a write replaces the slot's rows, so a slot's
 * places go in one call.
 */
export async function writeSettledSlotStandings(prisma: PrismaClient, contestId: string, contestSeasonSlotId: string, places: readonly SettledSlotPlace[]): Promise<void> {
  const writes: ContestEntrySlotStandingWrite[] = places.map(({ rosterPicks = null, ...place }) => ({ ...standingOf(contestId, place), contestSeasonSlotId, survivor: null, rosterPicks }));
  await seedUnit(prisma, async () => adaptersOver(prisma).contestEntrySlotStandings.upsertMany(contestId, [contestSeasonSlotId], writes, []));
}

/** Writes the squads' finishes of a settled contest, as settlement writes them (`ContestFinishRepository.replaceContestFinishes`). */
export async function writeSquadFinishes(prisma: PrismaClient, contestId: string, finishes: readonly ContestSquadFinish[]): Promise<void> {
  await seedUnit(prisma, async () => ownersOver(prisma).championship.contestFinishes.replaceContestFinishes(contestId, finishes));
}
