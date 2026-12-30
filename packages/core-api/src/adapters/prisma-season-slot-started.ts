/**
 * The Season slot timing rules as Prisma filters, for the reads that pick rows by them:
 * - started (`hasSeasonSlotStarted`, #3010): a timed posted start (`startsAt`) that has passed, not
 *   cancelled; a day-only start (#3097) only once the slot's own play is under way or over;
 * - due to start (`isSeasonSlotDue`, #3097): started, or a day-only start whose day has begun in the
 *   sport league's time zone (`dayOnlyDay`).
 * A day's beginning depends on each row's zone, which SQL cannot work out, so a read first takes the
 * day-only slots within `DAY_ONLY_BAND_MS` of now and asks the owner which of them are due
 * (`dayOnlySlotsDueInBand`); the filters then decide every other day-only slot by its stored day alone,
 * which is due, or not, in every zone. A caller narrows to synced slots itself: a test slot goes by its
 * event's timing instead.
 */
import type { Prisma } from '@prisma/client';
import { DAY_MS, DAY_ONLY_SLOT_STARTED_STATUSES, DAY_ONLY_BAND_MS, hasSeasonSlotEnded, isSeasonSlotDue, NOT_OVER_SEASON_SLOT_STATUSES, SeasonSlotStatus, SportEventStatus, StartPrecision } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import type { RepositoryClient } from '../core/repository-client';

/** Any client that reads Season slots, the sport catalog owner's included. */
type SlotReads = Pick<RepositoryClient, 'sportLeagueSeasonCompetitionSlot'> | Pick<ClientFor<'sportCatalog'>, 'sportLeagueSeasonCompetitionSlot'>;

/**
 * The day-only synced slots within the band around `now` whose day has begun in their sport league's
 * time zone (`isSeasonSlotDue`), by id: the only day-only slots whose being due the stored day cannot
 * tell. Every due read passes them to its filter.
 * Due: a day-only slot whose day has begun: the due read that takes these ids acts on it.
 */
export async function dayOnlySlotsDueInBand(prisma: SlotReads, now: Date): Promise<string[]> {
  const rows = await prisma.sportLeagueSeasonCompetitionSlot.findMany({
    where: {
      isTestData: false,
      startsAtPrecision: StartPrecision.DATE,
      status: { notIn: [SeasonSlotStatus.CANCELLED, ...DAY_ONLY_SLOT_STARTED_STATUSES] },
      startsAt: { gt: bandStart(now), lte: new Date(now.getTime() + DAY_ONLY_BAND_MS) },
    },
    select: { id: true, status: true, startsAt: true, startsAtPrecision: true, isTestData: true, season: { select: { sportLeague: { select: { timeZone: true } } } } },
    orderBy: { id: 'asc' },
  });
  // A synced slot is judged by its own timing, so the event the started rule takes for a test slot is never read.
  // The rows are real slots, whose own dates start them: no event timing or syncs are read.
  const noEvent = { status: SportEventStatus.SCHEDULED, startDate: null, kindSyncProviders: [] };
  return rows.filter((row) => isSeasonSlotDue(row, noEvent, row.season.sportLeague.timeZone, now)).map((row) => row.id);
}

/**
 * The synced slots with a day-only end (#3570) whose last day has ended in their sport league's time
 * zone by `now` (`seasonSlotEndsBy`), by id, among those the stored day cannot tell: a day ends
 * between 10 h and 38 h after its stored 00:00 UTC in some zone. A slot stored earlier has ended
 * everywhere, one stored later in no zone. The in-progress read passes them to its filter.
 * Due: a day-only end whose day has ended: the in-progress read that takes these ids leaves it out.
 */
export async function dayOnlySlotsEndedInBand(prisma: SlotReads, now: Date): Promise<string[]> {
  const rows = await prisma.sportLeagueSeasonCompetitionSlot.findMany({
    where: { isTestData: false, endsAtPrecision: StartPrecision.DATE, endsAt: { gt: endBandStart(now), lte: endBandEnd(now) } },
    select: { id: true, endsAt: true, endsAtPrecision: true, season: { select: { sportLeague: { select: { timeZone: true } } } } },
    orderBy: { id: 'asc' },
  });
  return rows.filter((row) => hasSeasonSlotEnded(row, row.season.sportLeague.timeZone, now)).map((row) => row.id);
}

/** The earliest stored last day whose day may not yet have ended in some zone: before it, every zone's has. */
function endBandStart(now: Date): Date {
  return new Date(now.getTime() - DAY_MS - DAY_ONLY_BAND_MS);
}

/** The latest stored last day whose day may have ended in some zone: after it, no zone's has. */
function endBandEnd(now: Date): Date {
  return new Date(now.getTime() - DAY_MS + DAY_ONLY_BAND_MS);
}

/** The earliest stored day a day-only start may have and its day not yet have begun in some zone. */
function bandStart(now: Date): Date {
  return new Date(now.getTime() - DAY_ONLY_BAND_MS);
}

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

/**
 * A slot whose play is still to finish: not completed or cancelled. For a reader of another owner's
 * rows that asks which of them wait on a slot (the contests a slot's finish leaves unfinished, #3300).
 * Don't use for: whether a slot is in play now (`seasonSlotInProgressWhere`).
 */
export const SEASON_SLOT_NOT_OVER_WHERE = { status: { in: [...NOT_OVER_SEASON_SLOT_STATUSES] } } satisfies Prisma.SportLeagueSeasonCompetitionSlotWhereInput;

/**
 * A slot that started before `cutoff`, long past, whatever its status (#1195, #2976): a synced slot
 * goes by its own start, since one in play, decided or called off that long ago can never open a
 * contest, and one the sync has given no start yet has no date to age by, so it does not match. A
 * test slot, which the sync never schedules, goes by its event's start, as the one slot rule
 * (`hasSeasonSlotStarted`) reads it. For the drafts too old to open (`abandonedDraftWhere`).
 * Don't use for: whether a slot has started now (`seasonSlotDueWhere`), which reads its precision.
 */
export function seasonSlotStartedBeforeWhere(cutoff: Date): Prisma.SportLeagueSeasonCompetitionSlotWhereInput {
  return {
    OR: [
      // Not null said out loud: under `every`, a NOT EXISTS of the slots failing this, SQL reads
      // `NULL < cutoff` as unknown, so a slot with no start would not fail it.
      { isTestData: false, startsAt: { not: null, lt: cutoff } },
      { isTestData: true, eventSlot: { sportEvent: { startDate: { lt: cutoff } } } },
    ],
  };
}

/**
 * A slot due to start by `now` (`isSeasonSlotDue`): started, or a day-only start whose day has begun:
 * one stored before the band, or one of the band's `dueInBand` (`dayOnlySlotsDueInBand`).
 */
export function seasonSlotDueWhere(now: Date, dueInBand: readonly string[]): Prisma.SportLeagueSeasonCompetitionSlotWhereInput {
  return {
    status: { not: SeasonSlotStatus.CANCELLED },
    OR: [
      ...(seasonSlotStartedWhere(now).OR as Prisma.SportLeagueSeasonCompetitionSlotWhereInput[]),
      { startsAtPrecision: StartPrecision.DATE, startsAt: { lte: bandStart(now) } },
      { startsAtPrecision: StartPrecision.DATE, id: { in: [...dueInBand] } },
    ],
  };
}

/**
 * A slot with a posted start not yet due at `now`, the twin of `seasonSlotDueWhere`: a timed one
 * whose start is after `now`, or a day-only one not under way whose day has
 * not begun: stored after the band, or in the band and not one of its `dueInBand`.
 */
export function seasonSlotNotDueWhere(now: Date, dueInBand: readonly string[]): Prisma.SportLeagueSeasonCompetitionSlotWhereInput {
  return {
    status: { not: SeasonSlotStatus.CANCELLED },
    OR: [
      { startsAtPrecision: StartPrecision.DATE_TIME, startsAt: { gt: now } },
      {
        startsAtPrecision: StartPrecision.DATE,
        status: { notIn: [...DAY_ONLY_SLOT_STARTED_STATUSES] },
        // Its stored day may be before `now` and its day not yet begun (a western zone between
        // 00:00 UTC and its local midnight): only the band and the owner decide.
        startsAt: { gt: bandStart(now) },
        // `notIn: []` is no filter, which is right: no slot of the band is due.
        id: { notIn: [...dueInBand] },
      },
    ],
  };
}

/**
 * A slot in progress at `now` (#3385): due by the one rule, its play not over (not completed or
 * cancelled), and its posted end not passed (`seasonSlotEndsBy`, #3570): a timed end after `now`, or a
 * day-only end whose day has not ended in its league's zone: stored after the band, or in the band
 * and not one of `endedInBand` (`dayOnlySlotsEndedInBand`). A synced slot that has a posted start has
 * a posted end too: the events sync writes both together (`recordSyncedSlots`).
 */
export function seasonSlotInProgressWhere(now: Date, dueInBand: readonly string[], endedInBand: readonly string[]): Prisma.SportLeagueSeasonCompetitionSlotWhereInput {
  return {
    AND: [
      seasonSlotDueWhere(now, dueInBand),
      { status: { in: [...NOT_OVER_SEASON_SLOT_STATUSES] } },
      { OR: [
        { endsAtPrecision: StartPrecision.DATE_TIME, endsAt: { gt: now } },
        // Every one in `endedInBand` is stored inside the band, so the band's start is the stored day's only bound.
        { endsAtPrecision: StartPrecision.DATE, endsAt: { gt: endBandStart(now) }, id: { notIn: [...endedInBand] } },
      ] },
    ],
  };
}

/**
 * A slot not due at `after` that may be due by `by`: a timed one with its posted start after `after`
 * and at or before `by`, or a day-only one not due at `after` whose stored day is within the band of
 * `by`. The band is wider than the day by `by`, so a caller narrows by the one rule (`nextSlotToStart`).
 */
export function seasonSlotStartingWithinWhere(after: Date, by: Date, dueInBandAfter: readonly string[]): Prisma.SportLeagueSeasonCompetitionSlotWhereInput {
  return {
    AND: [
      seasonSlotNotDueWhere(after, dueInBandAfter),
      { OR: [{ startsAtPrecision: StartPrecision.DATE_TIME, startsAt: { lte: by } }, { startsAtPrecision: StartPrecision.DATE, startsAt: { lte: new Date(by.getTime() + DAY_ONLY_BAND_MS) } }] },
    ],
  };
}

/**
 * A sport event one of whose slots is due to start by `now`: a synced slot by the one rule, or a test
 * slot by the event's own timing, past its start or under way, since no sync schedules a test slot.
 * The test way reads the event itself rather than walking from its slot back to it: that walk joins
 * sport_events to itself, and Postgres answers the join by reading sport_events whole (#2985).
 */
export function sportEventSlotDueWhere(now: Date, dueInBand: readonly string[]): Prisma.SportEventWhereInput {
  return {
    OR: [
      { slots: { some: { seasonSlot: { isTestData: false, ...seasonSlotDueWhere(now, dueInBand) } } } },
      { slots: { some: { seasonSlot: { isTestData: true } } }, OR: [{ startDate: { lte: now } }, { status: SportEventStatus.IN_PROGRESS }] },
    ],
  };
}
