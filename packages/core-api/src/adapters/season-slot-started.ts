/**
 * The one rule for whether a Season slot has started (`hasSeasonSlotStarted`), as a Prisma filter.
 * Reads that ask whether an event or a contest's slot is under way read its slots through this,
 * never the event's computed `startDate` (rules/domain-model-conventions-rules.md §17 *The model,
 * not the clock, says what happened*).
 */
import type { Prisma } from '@prisma/client';
import { SeasonSlotStatus, SportEventStatus, STARTED_SEASON_SLOT_STATUSES } from '@poolmaster/shared/domain';

/**
 * The ways a Season slot has started by `at`, one filter each: a synced slot in progress or
 * complete, or not cancelled and past its first game's start (one with no start yet is not
 * scheduled, so it has not started); a test slot goes by its event, past its start or under way,
 * since no sync schedules it. A read that tests each way in its own `some` (a contest's covered
 * slots, scoped per way) takes these; any other takes `seasonSlotStartedBy`.
 */
export function seasonSlotStartedWays(at: Date): Prisma.SportLeagueSeasonCompetitionSlotWhereInput[] {
  return [
    { isTestData: false, status: { in: [...STARTED_SEASON_SLOT_STATUSES] } },
    { isTestData: false, status: { not: SeasonSlotStatus.CANCELLED }, startsAt: { lte: at } },
    { isTestData: true, eventSlot: { sportEvent: { OR: [{ startDate: { lte: at } }, { status: SportEventStatus.IN_PROGRESS }] } } },
  ];
}

/** A Season slot started by `at`, by the one rule. */
export function seasonSlotStartedBy(at: Date): Prisma.SportLeagueSeasonCompetitionSlotWhereInput {
  return { OR: seasonSlotStartedWays(at) };
}
