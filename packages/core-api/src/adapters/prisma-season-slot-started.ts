/**
 * The one "has this Season slot started" rule (`hasSeasonSlotStarted`, #3010) as Prisma filters, for
 * the reads that pick rows by it: a slot has started once its posted start (`startsAt`) has passed
 * and it is not cancelled; one with no posted start has not. The feed's status never decides it,
 * except for a day-only start (#3097), which only the slot's own play starts.
 * A caller narrows to synced slots itself: a test slot goes by its event's timing instead.
 */
import type { Prisma } from '@prisma/client';
import { DAY_ONLY_SLOT_STARTED_STATUSES, NOT_OVER_SEASON_SLOT_STATUSES, SeasonSlotStatus, SportEventStatus, StartPrecision } from '@poolmaster/shared/domain';

/**
 * A slot started by `now`: not cancelled, and its posted start a time of day at or before `now`, or
 * a day only (#3097) with its play under way or over (`DAY_ONLY_SLOT_STARTED_STATUSES`).
 */
function seasonSlotStartedWhere(now: Date): Prisma.SportLeagueSeasonCompetitionSlotWhereInput {
  return {
    status: { not: SeasonSlotStatus.CANCELLED },
    OR: [
      { startsAtPrecision: StartPrecision.DATE_TIME, startsAt: { lte: now } },
      { startsAtPrecision: StartPrecision.DATE, status: { in: [...DAY_ONLY_SLOT_STARTED_STATUSES] } },
    ],
  };
}

/** A slot with a posted start that has not started by `now`: the twin of `seasonSlotStartedWhere`, `startsAt` bounding the timed ones. */
function seasonSlotUnstartedWhere(startsAt: Prisma.DateTimeNullableFilter): Prisma.SportLeagueSeasonCompetitionSlotWhereInput {
  return {
    status: { not: SeasonSlotStatus.CANCELLED },
    OR: [
      { startsAtPrecision: StartPrecision.DATE_TIME, startsAt },
      { startsAtPrecision: StartPrecision.DATE, status: { notIn: [...DAY_ONLY_SLOT_STARTED_STATUSES] } },
    ],
  };
}

/**
 * A slot in progress at `now` (#3385): started by the one rule, its play not over (not completed or
 * cancelled), and its posted end not passed. A synced slot that has a posted start has a posted end
 * too: the events sync writes both together (`recordSyncedSlots`).
 */
export function seasonSlotInProgressWhere(now: Date): Prisma.SportLeagueSeasonCompetitionSlotWhereInput {
  return { AND: [seasonSlotStartedWhere(now), { status: { in: [...NOT_OVER_SEASON_SLOT_STATUSES] }, endsAt: { gt: now } }] };
}

/** A slot not started by `now`, with a posted start: a timed one ahead of `now`, or a day-only one whose play has not begun (#3097). */
export function seasonSlotNotStartedWhere(now: Date): Prisma.SportLeagueSeasonCompetitionSlotWhereInput {
  return seasonSlotUnstartedWhere({ gt: now });
}

/**
 * A slot not started at `after` that starts by `by`: a timed one with its posted start after `after`
 * and at or before `by`, or a day-only one whose play has not begun and whose day is by `by` (#3097).
 */
export function seasonSlotStartingWithinWhere(after: Date, by: Date): Prisma.SportLeagueSeasonCompetitionSlotWhereInput {
  return { AND: [seasonSlotUnstartedWhere({ gt: after }), { startsAt: { lte: by } }] };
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

