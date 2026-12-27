/**
 * Settled places, as a read's input: written through the writers settlement itself calls (the
 * frozen entry standings, the per-slot standings, the squads' finishes), with the places the test
 * names. A test whose subject is settlement settles the contest instead (`finishSlotsAndSettle`).
 *
 * Test code only.
 */
import type { PrismaClient } from '@prisma/client';
import type { ContestEntrySlotStandingWrite, ContestEntryStandingWrite } from '@poolmaster/shared/db';
import type { ContestSquadFinish } from '@poolmaster/shared/domain';
import { adaptersOver, seedUnit } from './adapters-over';

/** An entry's settled place; the rest of its frozen standing defaults to a settled board's. */
export type SettledPlace = Pick<ContestEntryStandingWrite, 'contestEntryId' | 'position'> & Partial<Omit<ContestEntryStandingWrite, 'contestId' | 'contestEntryId' | 'position' | 'survivor' | 'bracket'>>;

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
export async function writeSettledSlotStandings(prisma: PrismaClient, contestId: string, contestSeasonSlotId: string, places: readonly SettledPlace[]): Promise<void> {
  const writes: ContestEntrySlotStandingWrite[] = places.map((place) => ({ ...standingOf(contestId, place), contestSeasonSlotId, survivor: null, rosterPicks: null }));
  await seedUnit(prisma, async () => adaptersOver(prisma).contestEntrySlotStandings.upsertMany(contestId, [contestSeasonSlotId], writes, []));
}

/** Writes the squads' finishes of a settled contest, as settlement writes them (`ChampionshipRepository.replaceContestFinishes`). */
export async function writeSquadFinishes(prisma: PrismaClient, contestId: string, finishes: readonly ContestSquadFinish[]): Promise<void> {
  await seedUnit(prisma, async () => adaptersOver(prisma).championships.replaceContestFinishes(contestId, finishes));
}
