/**
 * Prisma adapter for Season slot status (#2013): each slot of a set of events with its Matches' statuses,
 * in one read however many slots and Matches it has, and the guarded write that moves a
 * slot's status, keeping the root admin who set it by hand (#2013).
 */

import { PrismaSeasonSlotStatus, PrismaStartPrecision, type Prisma } from '@prisma/client';
import type { EventSlotKey, EventSlotState, SeasonSlotStatusMoveWrite, SeasonSlotStatusState, SlotStatusRepository, SlotStatusState, UnplayedSlotCandidate } from '@poolmaster/shared/db';
import { SeasonSlotStatus, type BackgroundJobRequest, type MatchStatus } from '@poolmaster/shared/domain';
import { moveSeasonSlotStatus, updateSeasonSlotsWhere } from './season-slot-status';
import { updateGamesWhere, updateMatchesWhere } from './match-status';
import { insertBackgroundJobs } from './prisma-background-job-repository';
import type { RepositoryClient, RepositoryTransactionClient } from '../core/repository-client';

/** A slot's own facts and its Season slot's. */
const EVENT_SLOT_SELECT = {
  id: true,
  sportEventId: true,
  sportLeagueSeasonCompetitionSlotId: true,
  sportLeagueSeasonId: true,
  feedFinalAt: true,
  seasonSlot: { select: { status: true, sportLeagueId: true, isTestData: true, sportLeagueSeasonCompetitionId: true } },
} as const satisfies Prisma.SportEventSlotSelect;

/** The same with its rounds' Match statuses (#2371), read with it. */
const SLOT_STATUS_SELECT = {
  ...EVENT_SLOT_SELECT,
  rounds: { select: { matches: { select: { status: true } } } },
} as const satisfies Prisma.SportEventSlotSelect;

function toEventSlotState(slot: Prisma.SportEventSlotGetPayload<{ select: typeof EVENT_SLOT_SELECT }>): EventSlotState {
  return {
    sportEventId: slot.sportEventId,
    seasonSlotId: slot.sportLeagueSeasonCompetitionSlotId,
    sportLeagueSeasonId: slot.sportLeagueSeasonId,
    seasonCompetitionId: slot.seasonSlot.sportLeagueSeasonCompetitionId,
    sportLeagueId: slot.seasonSlot.sportLeagueId,
    status: slot.seasonSlot.status,
    isTestData: slot.seasonSlot.isTestData,
    feedFinal: slot.feedFinalAt !== null,
  };
}

function toSlotStatusState(slot: Prisma.SportEventSlotGetPayload<{ select: typeof SLOT_STATUS_SELECT }>): SlotStatusState {
  return { ...toEventSlotState(slot), matchStatuses: slot.rounds.flatMap((round) => round.matches.map((match) => match.status)) };
}

export class PrismaSlotStatusRepository implements SlotStatusRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async findBySportEvents(sportEventIds: readonly string[]): Promise<SlotStatusState[]> {
    if (sportEventIds.length === 0) return [];
    // One read with each slot's rounds' Match statuses (#2371): the settled check before every result write reads it.
    const slots = await this.prisma.sportEventSlot.findMany({ where: { sportEventId: { in: [...sportEventIds] } }, select: SLOT_STATUS_SELECT, orderBy: { id: 'asc' } });
    return slots.map(toSlotStatusState);
  }

  async findEventSlots(sportEventId: string): Promise<EventSlotState[]> {
    const slots = await this.prisma.sportEventSlot.findMany({ where: { sportEventId }, select: EVENT_SLOT_SELECT, orderBy: { id: 'asc' } });
    return slots.map(toEventSlotState);
  }

  async findMatchStatuses({ sportEventId, seasonSlotId }: EventSlotKey): Promise<MatchStatus[]> {
    // Through the event's rounds, which their event finds.
    const rounds = await this.prisma.sportEventRound.findMany({
      where: { sportEventId, eventSlot: { sportLeagueSeasonCompetitionSlotId: seasonSlotId } },
      select: { matches: { select: { status: true } } },
    });
    return rounds.flatMap((round) => round.matches.map((match) => match.status));
  }

  async findSlots(slots: readonly EventSlotKey[]): Promise<EventSlotState[]> {
    if (slots.length === 0) return [];
    const rows = await this.prisma.sportEventSlot.findMany({
      where: { OR: slots.map(({ sportEventId, seasonSlotId }) => ({ sportEventId, sportLeagueSeasonCompetitionSlotId: seasonSlotId })) },
      select: EVENT_SLOT_SELECT,
      orderBy: { id: 'asc' },
    });
    return rows.map(toEventSlotState);
  }

  async findSlotWithMatchStatuses({ sportEventId, seasonSlotId }: EventSlotKey): Promise<SlotStatusState | null> {
    const slot = await this.prisma.sportEventSlot.findFirst({ where: { sportEventId, sportLeagueSeasonCompetitionSlotId: seasonSlotId }, select: SLOT_STATUS_SELECT });
    return slot === null ? null : toSlotStatusState(slot);
  }

  async moveStatus(seasonSlotId: string, { movedAt, setBy, startsNow, ...move }: SeasonSlotStatusMoveWrite, jobs: readonly BackgroundJobRequest[]): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const moved = await moveSeasonSlotStatus(tx, [seasonSlotId], move, movedAt, setBy);
      if (moved.length === 0) return false;
      if (startsNow !== undefined) await startTestSlotNow(tx, seasonSlotId, startsNow);
      await insertBackgroundJobs(tx, jobs);
      return true;
    });
  }

  async findSeasonSlot(seasonSlotId: string): Promise<SeasonSlotStatusState | null> {
    // One statement: the slot with the event that plays it and its Season's schedule state (#3505).
    const slot = await this.prisma.sportLeagueSeasonCompetitionSlot.findUnique({
      relationLoadStrategy: 'join',
      where: { id: seasonSlotId },
      select: { id: true, sportLeagueId: true, sportLeagueSeasonId: true, sportLeagueSeasonCompetitionId: true, status: true, isTestData: true, eventSlot: { select: { sportEventId: true } }, season: { select: { scheduleState: true } } },
    });
    return slot === null ? null : {
      seasonSlotId: slot.id,
      sportLeagueId: slot.sportLeagueId,
      sportLeagueSeasonId: slot.sportLeagueSeasonId,
      seasonCompetitionId: slot.sportLeagueSeasonCompetitionId,
      status: slot.status,
      isTestData: slot.isTestData,
      sportEventId: slot.eventSlot?.sportEventId ?? null,
      seasonScheduleState: slot.season.scheduleState,
    };
  }

  async findUnplayedCandidate(seasonSlotId: string): Promise<UnplayedSlotCandidate | null> {
    const slot = await this.prisma.sportLeagueSeasonCompetitionSlot.findUnique({
      where: { id: seasonSlotId, ...UNPLAYED_CANDIDATE },
      select: { id: true, sportLeagueId: true, sportLeagueSeasonCompetitionId: true },
    });
    return slot === null ? null : { seasonSlotId: slot.id, sportLeagueId: slot.sportLeagueId, seasonCompetitionId: slot.sportLeagueSeasonCompetitionId };
  }

  async cancelUnplayed(seasonSlotId: string, cancelledAt: Date): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      // The candidate check reads the slot by its id; the write is guarded by its status alone, as an
      // update filtering on the slot's event and contests would read their tables whole.
      const candidate = await tx.sportLeagueSeasonCompetitionSlot.findUnique({ where: { id: seasonSlotId, ...UNPLAYED_CANDIDATE }, select: { id: true } });
      if (candidate === null) return false;
      const moved = await moveSeasonSlotStatus(tx, [seasonSlotId], { from: [SeasonSlotStatus.SCHEDULED], to: SeasonSlotStatus.CANCELLED }, cancelledAt);
      return moved.length > 0;
    });
  }
}

/**
 * A test slot a root admin started begins at `startsNow` (#3078): its posted start, and its first
 * kickoff (every Match and Game kicking off at the earliest time any of them does), move to it while
 * still ahead, so its lock passes as a real slot's does when its first game kicks off. Its later
 * games keep their kickoffs, and their picks stay open until them. A real slot is left alone: its
 * starts are the feed's.
 * Due: a test slot's posted start still ahead of the moment a root admin starts it, which moves to it.
 */
async function startTestSlotNow(tx: RepositoryTransactionClient, seasonSlotId: string, startsNow: Date): Promise<void> {
  const slot = await tx.sportLeagueSeasonCompetitionSlot.findUnique({
    where: { id: seasonSlotId, isTestData: true },
    select: { eventSlot: { select: { id: true, sportEventId: true } } },
  });
  if (slot === null) return;
  const { eventSlot } = slot;
  if (eventSlot === null) return;
  await updateSeasonSlotsWhere(tx, { id: seasonSlotId, startsAt: { gt: startsNow } }, { startsAt: startsNow, startsAtPrecision: PrismaStartPrecision.DATE_TIME });
  const { sportEventId, id: sportEventSlotId } = eventSlot;
  const matchesOfSlot = { sportEventId, sportEventRound: { sportEventId, sportEventSlotId } } satisfies Prisma.SportEventRoundMatchWhereInput;
  const gamesOfSlot = { sportEventId, sportEventSlotId } satisfies Prisma.SportEventRoundMatchGameWhereInput;
  const { _min: earliestMatch } = await tx.sportEventRoundMatch.aggregate({ where: matchesOfSlot, _min: { scheduledDate: true } });
  const { _min: earliestGame } = await tx.sportEventRoundMatchGame.aggregate({ where: gamesOfSlot, _min: { scheduledDate: true } });
  const first = earlierOf(earliestMatch.scheduledDate, earliestGame.scheduledDate);
  // A first game already kicked off leaves the kickoffs as they are.
  if (first === null || first <= startsNow) return;
  const kickoff = { scheduledDate: startsNow, scheduledDatePrecision: PrismaStartPrecision.DATE_TIME };
  await updateMatchesWhere(tx, { ...matchesOfSlot, scheduledDate: first }, kickoff);
  await updateGamesWhere(tx, { ...gamesOfSlot, scheduledDate: first }, kickoff);
}

/** The earlier of the two moments; the other where one is null, null where both are. */
function earlierOf(a: Date | null, b: Date | null): Date | null {
  if (a === null || b === null) return a ?? b;
  return a < b ? a : b;
}

/** A real, SCHEDULED Season slot no event plays and no contest covers: one the feed may cancel as unplayed (26.4c). */
const UNPLAYED_CANDIDATE = {
  status: PrismaSeasonSlotStatus.SCHEDULED,
  isTestData: false,
  eventSlot: { is: null },
  contestSlots: { none: {} },
} satisfies Prisma.SportLeagueSeasonCompetitionSlotWhereInput;
