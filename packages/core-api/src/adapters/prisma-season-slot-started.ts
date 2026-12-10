/**
 * The one "has this Season slot started" rule (`hasSeasonSlotStarted`, #3010) as Prisma filters, for
 * the reads that pick rows by it: a slot has started once its posted start (`startsAt`) has passed
 * and it is not cancelled; one with no posted start has not. The feed's status never decides it.
 * A caller narrows to synced slots itself: a test slot goes by its event's timing instead.
 */
import type { Prisma } from '@prisma/client';
import { SeasonSlotStatus, SportEventStatus } from '@poolmaster/shared/domain';

/** A slot started by `now`: not cancelled, its posted start at or before `now`. */
function seasonSlotStartedWhere(now: Date): Prisma.SportLeagueSeasonCompetitionSlotWhereInput {
  return { status: { not: SeasonSlotStatus.CANCELLED }, startsAt: { lte: now } };
}

/** A slot not started by `now`, with a posted start ahead: not cancelled, its posted start after `now`. */
export function seasonSlotNotStartedWhere(now: Date): Prisma.SportLeagueSeasonCompetitionSlotWhereInput {
  return { status: { not: SeasonSlotStatus.CANCELLED }, startsAt: { gt: now } };
}

/** A slot not started at `after` that starts by `by`: not cancelled, its posted start after `after` and at or before `by`. */
export function seasonSlotStartingWithinWhere(after: Date, by: Date): Prisma.SportLeagueSeasonCompetitionSlotWhereInput {
  return { status: { not: SeasonSlotStatus.CANCELLED }, startsAt: { gt: after, lte: by } };
}

/**
 * The two ways a slot of any kind has started by `now`, one filter each: a synced slot by
 * `seasonSlotStartedWhere`, a test slot by its event, past its start or under way, since no sync
 * schedules it. A read that tests each way in its own `some` (a contest's covered slots, scoped per
 * way) maps over these; any other takes `anySeasonSlotStartedWhere`.
 */
export function seasonSlotStartedWays(now: Date): Prisma.SportLeagueSeasonCompetitionSlotWhereInput[] {
  return [
    { isTestData: false, ...seasonSlotStartedWhere(now) },
    { isTestData: true, eventSlot: { sportEvent: { OR: [{ startDate: { lte: now } }, { status: SportEventStatus.IN_PROGRESS }] } } },
  ];
}

/**
 * A sport event one of whose slots has started by `now`: a synced slot by the one rule, or a test
 * slot by the event's own timing, past its start or under way, since no sync schedules a test slot.
 * The test way reads the event itself rather than walking from its slot back to it: that walk joins
 * sport_events to itself, and Postgres answers the join by reading sport_events whole (#2985).
 */
export function sportEventSlotStartedWhere(now: Date): Prisma.SportEventWhereInput {
  return {
    OR: [
      { slots: { some: { seasonSlot: { isTestData: false, ...seasonSlotStartedWhere(now) } } } },
      { slots: { some: { seasonSlot: { isTestData: true } } }, OR: [{ startDate: { lte: now } }, { status: SportEventStatus.IN_PROGRESS }] },
    ],
  };
}

/**
 * An event slot whose start matches `start` (#2985): a synced slot by its posted start (its first
 * game's), a test slot by its event's, since no sync schedules a test slot. Never the event's
 * computed start, which on an event of many slots is its first slot's. A Game with no kickoff of
 * its own goes by this.
 */
export function eventSlotStartsWhere(start: Prisma.DateTimeFilter): Prisma.SportEventSlotWhereInput {
  return { seasonSlot: { OR: [{ isTestData: false, startsAt: start }, { isTestData: true, eventSlot: { sportEvent: { startDate: start } } }] } };
}
