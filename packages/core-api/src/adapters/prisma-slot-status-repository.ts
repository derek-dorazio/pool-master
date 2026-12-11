/**
 * Prisma adapter for Season slot status (#2013): each slot of an event with its Matches' statuses,
 * in one read however many slots and Matches it has, and the guarded write that moves a
 * slot's status, keeping the root admin who set it by hand (#2013).
 */

import { PrismaSeasonSlotStatus, PrismaStartPrecision, type Prisma, type PrismaClient } from '@prisma/client';
import type { SlotStatusRepository, SlotStatusSetBy, SlotStatusState, UnplayedSlotCandidate } from '@poolmaster/shared/db';
import type { BackgroundJobRequest, SeasonSlotStatus } from '@poolmaster/shared/domain';
import { insertBackgroundJobs } from './prisma-background-job-repository';

export class PrismaSlotStatusRepository implements SlotStatusRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findBySportEvent(sportEventId: string): Promise<SlotStatusState[]> {
    // One read with each slot's rounds' Match statuses (#2371): the settled check before every result write reads it.
    const slots = await this.prisma.sportEventSlot.findMany({
      where: { sportEventId },
      select: {
        id: true,
        sportLeagueSeasonCompetitionSlotId: true,
        feedFinalAt: true,
        seasonSlot: { select: { status: true, sportLeagueId: true, isTestData: true, sportLeagueSeasonCompetitionId: true } },
        rounds: { select: { matches: { select: { status: true } } } },
      },
      orderBy: { id: 'asc' },
    });
    return slots.map((slot) => ({
      seasonSlotId: slot.sportLeagueSeasonCompetitionSlotId,
      seasonCompetitionId: slot.seasonSlot.sportLeagueSeasonCompetitionId,
      sportLeagueId: slot.seasonSlot.sportLeagueId,
      status: slot.seasonSlot.status,
      isTestData: slot.seasonSlot.isTestData,
      feedFinal: slot.feedFinalAt !== null,
      matchStatuses: slot.rounds.flatMap((round) => round.matches.map((match) => match.status)),
    }));
  }

  async transitionStatus(
    seasonSlotId: string,
    { from, to, setBy, startsNow }: { from: SeasonSlotStatus; to: SeasonSlotStatus; setBy?: SlotStatusSetBy; startsNow?: Date },
    jobs: readonly BackgroundJobRequest[],
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const moved = await tx.sportLeagueSeasonCompetitionSlot.updateMany({
        where: { id: seasonSlotId, status: from },
        data: { status: to, statusSetAt: setBy?.at ?? null, statusSetByUserId: setBy?.userId ?? null },
      });
      if (moved.count === 0) return false;
      if (startsNow !== undefined) await startTestSlotNow(tx, seasonSlotId, startsNow);
      await insertBackgroundJobs(tx, jobs);
      return true;
    });
  }

  async findUnplayedCandidate(seasonSlotId: string): Promise<UnplayedSlotCandidate | null> {
    const slot = await this.prisma.sportLeagueSeasonCompetitionSlot.findUnique({
      where: { id: seasonSlotId, ...UNPLAYED_CANDIDATE },
      select: { id: true, sportLeagueId: true, sportLeagueSeasonCompetitionId: true },
    });
    return slot === null ? null : { seasonSlotId: slot.id, sportLeagueId: slot.sportLeagueId, seasonCompetitionId: slot.sportLeagueSeasonCompetitionId };
  }

  async cancelUnplayed(seasonSlotId: string, jobs: readonly BackgroundJobRequest[]): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      // The candidate check reads the slot by its id; the write is guarded by its status alone, as an
      // update filtering on the slot's event and contests would read their tables whole.
      const candidate = await tx.sportLeagueSeasonCompetitionSlot.findUnique({ where: { id: seasonSlotId, ...UNPLAYED_CANDIDATE }, select: { id: true } });
      if (candidate === null) return false;
      const moved = await tx.sportLeagueSeasonCompetitionSlot.updateMany({
        where: { id: seasonSlotId, status: PrismaSeasonSlotStatus.SCHEDULED },
        data: { status: PrismaSeasonSlotStatus.CANCELLED, statusSetAt: null, statusSetByUserId: null },
      });
      if (moved.count === 0) return false;
      await insertBackgroundJobs(tx, jobs);
      return true;
    });
  }
}

/**
 * A test slot a root admin started begins at `startsNow` (#3078): its posted start, and its Matches'
 * and Games' kickoffs, that are still ahead move to it, so its lock passes as a real slot's does
 * when its games kick off. A real slot is left alone: its starts are the feed's.
 * Due: the starts still ahead of the moment a root admin starts a test slot, which move to it.
 */
async function startTestSlotNow(tx: Prisma.TransactionClient, seasonSlotId: string, startsNow: Date): Promise<void> {
  const slot = await tx.sportLeagueSeasonCompetitionSlot.findUnique({
    where: { id: seasonSlotId, isTestData: true },
    select: { eventSlot: { select: { id: true, sportEventId: true, rounds: { select: { id: true } } } } },
  });
  if (slot === null) return;
  const { eventSlot } = slot;
  if (eventSlot === null) return;
  const ahead = { gt: startsNow };
  const kickoff = { scheduledDate: startsNow, scheduledDatePrecision: PrismaStartPrecision.DATE_TIME };
  await tx.sportLeagueSeasonCompetitionSlot.updateMany({ where: { id: seasonSlotId, startsAt: ahead }, data: { startsAt: startsNow } });
  await tx.sportEventRoundMatch.updateMany({ where: { sportEventRoundId: { in: eventSlot.rounds.map((round) => round.id) }, scheduledDate: ahead }, data: kickoff });
  await tx.sportEventRoundMatchGame.updateMany({ where: { sportEventId: eventSlot.sportEventId, sportEventSlotId: eventSlot.id, scheduledDate: ahead }, data: kickoff });
}

/** A real, SCHEDULED Season slot no event plays and no contest covers: one the feed may cancel as unplayed (26.4c). */
const UNPLAYED_CANDIDATE = {
  status: PrismaSeasonSlotStatus.SCHEDULED,
  isTestData: false,
  eventSlot: { is: null },
  contestSlots: { none: {} },
} satisfies Prisma.SportLeagueSeasonCompetitionSlotWhereInput;
