/**
 * The one "has this Season slot started" rule (`hasSeasonSlotStarted`, #3010) as Prisma filters, for
 * the reads that pick rows by it: a slot has started once its posted start (`startsAt`) has passed
 * and it is not cancelled; one with no posted start has not. The feed's status never decides it.
 * A caller narrows to synced slots itself: a test slot goes by its event's timing instead.
 */
import type { Prisma } from '@prisma/client';
import { NOT_OVER_SEASON_SLOT_STATUSES, SeasonSlotStatus, SportEventStatus } from '@poolmaster/shared/domain';

/** A slot started by `now`: not cancelled, its posted start at or before `now`. */
function seasonSlotStartedWhere(now: Date): Prisma.SportLeagueSeasonCompetitionSlotWhereInput {
  return { status: { not: SeasonSlotStatus.CANCELLED }, startsAt: { lte: now } };
}

/**
 * A slot in progress at `now` (#3385): started by the one rule (its posted start passed), its play
 * not over (not completed or cancelled), and its posted end not passed. A synced slot that has a
 * posted start has a posted end too: the events sync writes both together (`recordSyncedSlots`).
 */
export function seasonSlotInProgressWhere(now: Date): Prisma.SportLeagueSeasonCompetitionSlotWhereInput {
  return { AND: [seasonSlotStartedWhere(now), { status: { in: [...NOT_OVER_SEASON_SLOT_STATUSES] }, endsAt: { gt: now } }] };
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

