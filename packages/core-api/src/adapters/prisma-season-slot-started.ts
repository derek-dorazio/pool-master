/**
 * The one "has this Season slot started" rule (`hasSeasonSlotStarted`, #3010) as Prisma filters, for
 * the reads that pick rows by it: a slot has started once its posted start (`startsAt`) has passed
 * and it is not cancelled; one with no posted start has not. The feed's status never decides it.
 * A caller narrows to synced slots itself: a test slot goes by its event's timing instead.
 */
import type { Prisma } from '@prisma/client';
import { SeasonSlotStatus } from '@poolmaster/shared/domain';

/** A slot started by `now`: not cancelled, its posted start at or before `now`. */
export function seasonSlotStartedWhere(now: Date): Prisma.SportLeagueSeasonCompetitionSlotWhereInput {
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
