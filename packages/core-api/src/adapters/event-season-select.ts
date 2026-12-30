/**
 * What the sport catalog lets a row of an event join up to (#3993): its Season with its league and
 * sport, and each Season slot it plays with the slot's definition and that definition's place in
 * play. The sport catalog owns these selects and the functions that read their rows, so what a
 * league, a Season slot or a definition is in an event's answer is said here once; an event read
 * selects one, hands the row to its function and keeps what that returns.
 *
 * Each goes up only, along required relations, and holds the parents' own columns. What a league
 * has many of (its syncs, a slot's seats, games or templates) is asked of its owner by id.
 *
 * A read that picks its rows by a fact of a Season slot or its definition takes the filter from
 * here too (`SLOT_NOT_CANCELLED_WHERE` and those after it), or from `season-slot-select.ts`,
 * `prisma-season-slot-started.ts` (starts, ends and not over) and `prisma-lock.ts` (locks), so what the fact
 * means is said once. A filter on a Season slot's id or a foreign key needs none.
 */
import type { Prisma } from '@prisma/client';
import { compareCoveredSlots, compareInPlayOrder, SeasonSlotStatus, SlotKind, type PlayOrderSlot, type SportLeagueSeasonSlot } from '@poolmaster/shared/domain';
import { SEASON_SLOT_SELECT, toSeasonSlot } from './season-slot-select';
import { SLOT_PLACE_SELECT, slotPlaceOf } from './slot-place-select';

/**
 * An event's Season, league and sport. Select it on an event as `sportLeagueSeason`; read it with
 * `eventLeagueOf`.
 * Don't use for: how the league is synced (`EventSeasonReader.findSyncs`), or a league read by its
 * own id (`SportLeagueRepository`).
 */
export const EVENT_LEAGUE_SELECT = {
  select: {
    championshipYear: true,
    sportLeague: {
      select: {
        name: true, participantType: true, scoringFamily: true, timeZone: true, autoReleaseDaysBeforeStart: true,
        sport: { select: { sport: true, urlSegment: true } },
      },
    },
  },
} as const satisfies Prisma.SportLeagueSeasonDefaultArgs;

/** An event's Season and league, from a row selected with `EVENT_LEAGUE_SELECT`. */
export function eventLeagueOf({ championshipYear, sportLeague: { name, sport, ...league } }: Prisma.SportLeagueSeasonGetPayload<typeof EVENT_LEAGUE_SELECT>) {
  return { championshipYear, sportLeagueName: name, sport: sport.sport, sportUrlSegment: sport.urlSegment, ...league };
}

/**
 * The profile an event's league scores its players' Games under. Select it on an event as
 * `sportLeagueSeason`; read it with `scoringProfileIdOf`.
 * Don't use for: the profile's weights (`PlatformScoringProfileRepository.findWeights`).
 */
export const EVENT_SCORING_PROFILE_SELECT = {
  select: { sportLeague: { select: { platformScoringProfileId: true } } },
} as const satisfies Prisma.SportLeagueSeasonDefaultArgs;

/** The league's scoring profile's id, from a row selected with `EVENT_SCORING_PROFILE_SELECT`; null for a league naming none. */
export function scoringProfileIdOf({ sportLeague }: Prisma.SportLeagueSeasonGetPayload<typeof EVENT_SCORING_PROFILE_SELECT>): string | null {
  return sportLeague.platformScoringProfileId;
}

/**
 * When a Season slot an event plays starts, and whether it is test data. Select it on an event slot
 * as `seasonSlot`; read it with `slotStartOf`.
 * Don't use for: which slots are due now (`EventSeasonReader.findDaySlotsDue`).
 */
export const SLOT_START_SELECT = {
  select: { id: true, status: true, startsAt: true, startsAtPrecision: true, isTestData: true },
} as const satisfies Prisma.SportLeagueSeasonCompetitionSlotDefaultArgs;

/** A slot's start, from a row selected with `SLOT_START_SELECT`. */
export function slotStartOf(row: Prisma.SportLeagueSeasonCompetitionSlotGetPayload<typeof SLOT_START_SELECT>) {
  return row;
}

/**
 * A Season slot an event plays, with its definition's own columns. Select it on an event slot as
 * `seasonSlot`; read it with `slotPlayOf`.
 * Don't use for: slots put in play order (`PLACED_SLOT_PLAY_SELECT`).
 */
export const SLOT_PLAY_SELECT = {
  select: {
    isTestData: true,
    definition: { select: { id: true, key: true, name: true, slotKind: true, weekNumber: true, matchFormat: true, canEndTied: true, periodUnit: true, periodCount: true } },
  },
} as const satisfies Prisma.SportLeagueSeasonCompetitionSlotDefaultArgs;

/** A played slot's definition and whether the slot is test data, from a row selected with `SLOT_PLAY_SELECT`. */
export function slotPlayOf({ isTestData, definition }: Prisma.SportLeagueSeasonCompetitionSlotGetPayload<typeof SLOT_PLAY_SELECT>) {
  return { isTestData, ...definition };
}

/**
 * `SLOT_PLAY_SELECT` with the definition's competition and that competition's place in its phase:
 * what puts slots in play order. Read it with `placedSlotPlayOf`.
 * Don't use for: a whole Season slot (`PLACED_SEASON_SLOT_SELECT`).
 */
export const PLACED_SLOT_PLAY_SELECT = {
  select: {
    isTestData: true,
    definition: {
      select: {
        ...SLOT_PLAY_SELECT.select.definition.select,
        competition: { select: { ...SLOT_PLACE_SELECT.competition.select, name: true, fieldSource: true, eventGrouping: true } },
      },
    },
  },
} as const satisfies Prisma.SportLeagueSeasonCompetitionSlotDefaultArgs;

/** A played slot's definition with its competition and place in play, from a row selected with `PLACED_SLOT_PLAY_SELECT`. */
export function placedSlotPlayOf({ isTestData, definition: { competition, ...definition } }: Prisma.SportLeagueSeasonCompetitionSlotGetPayload<typeof PLACED_SLOT_PLAY_SELECT>) {
  const { id, name, fieldSource, eventGrouping } = competition;
  return { isTestData, ...definition, ...slotPlaceOf({ competition }), competition: { id, name, fieldSource, eventGrouping } };
}

/** The slot definitions an event covers, in play order, from its slots' `PLACED_SLOT_PLAY_SELECT` rows. */
export function inCoveredOrder(slots: ReadonlyArray<{ seasonSlot: Prisma.SportLeagueSeasonCompetitionSlotGetPayload<typeof PLACED_SLOT_PLAY_SELECT> }>) {
  return slots.map(({ seasonSlot }) => placedSlotPlayOf(seasonSlot)).sort(compareCoveredSlots);
}

/** A whole Season slot with where its definition sits in play. Read an event's with `slotsInPlayOrder`. */
export const PLACED_SEASON_SLOT_SELECT = {
  select: {
    ...SEASON_SLOT_SELECT,
    definition: { select: { ...SEASON_SLOT_SELECT.definition.select, ...SLOT_PLACE_SELECT } },
  },
} as const satisfies Prisma.SportLeagueSeasonCompetitionSlotDefaultArgs;

type PlacedSeasonSlotRow = Prisma.SportLeagueSeasonCompetitionSlotGetPayload<typeof PLACED_SEASON_SLOT_SELECT>;

/** A Season slot read with its definition's place, as the slot and its place in the one play order (`compareInPlayOrder`). */
export function placedSeasonSlot(row: PlacedSeasonSlotRow): { seasonSlot: SportLeagueSeasonSlot; place: PlayOrderSlot } {
  const { definition: { competition, ...definition }, ...slot } = row;
  const seasonSlot = toSeasonSlot({ ...slot, definition });
  return { seasonSlot, place: { ...seasonSlot, ...slotPlaceOf({ competition }) } };
}

/** An event's Season slots in play order, from `PLACED_SEASON_SLOT_SELECT` rows. */
export function slotsInPlayOrder(rows: readonly PlacedSeasonSlotRow[]): SportLeagueSeasonSlot[] {
  return rows.map(placedSeasonSlot).sort((a, b) => compareInPlayOrder(a.place, b.place)).map(({ seasonSlot }) => seasonSlot);
}

/**
 * A Season slot an event plays with its own dates and its Season's year, as an event page shows the
 * slot. Read it with `shownSlotOf`.
 * Don't use for: a whole Season slot (`PLACED_SEASON_SLOT_SELECT`).
 */
export const SHOWN_SLOT_SELECT = {
  select: {
    ...SLOT_START_SELECT.select,
    sportLeagueCompetitionSlotId: true, endsAt: true, windowStartsAt: true, windowEndsAt: true,
    season: { select: { championshipYear: true } },
  },
} as const satisfies Prisma.SportLeagueSeasonCompetitionSlotDefaultArgs;

/** A slot as an event page shows it: its own dates, its games' else its published window's (#2623). */
export function shownSlotOf({ sportLeagueCompetitionSlotId, endsAt, windowStartsAt, windowEndsAt, season, ...start }: Prisma.SportLeagueSeasonCompetitionSlotGetPayload<typeof SHOWN_SLOT_SELECT>) {
  const placed = start.startsAt !== null;
  return {
    slotDefinitionId: sportLeagueCompetitionSlotId,
    championshipYear: season.championshipYear,
    startDate: placed ? start.startsAt : windowStartsAt,
    endDate: placed ? endsAt : windowEndsAt,
    start,
  };
}

/**
 * The slot definition a Season slot plays, by its id alone. Select it on an event slot as
 * `seasonSlot`; read it with `slotDefinitionIdOf`.
 * Don't use for: what the definition says (`SLOT_PLAY_SELECT`).
 */
export const SLOT_DEFINITION_ID_SELECT = {
  select: { sportLeagueCompetitionSlotId: true },
} as const satisfies Prisma.SportLeagueSeasonCompetitionSlotDefaultArgs;

/** A Season slot's definition's id, from a row selected with `SLOT_DEFINITION_ID_SELECT`. */
export function slotDefinitionIdOf(row: Prisma.SportLeagueSeasonCompetitionSlotGetPayload<typeof SLOT_DEFINITION_ID_SELECT>): string {
  return row.sportLeagueCompetitionSlotId;
}

/**
 * A Season slot that still stands: any but a cancelled one, played or not.
 * Don't use for: a slot still to be played out (`SEASON_SLOT_NOT_OVER_WHERE`).
 */
export const SLOT_NOT_CANCELLED_WHERE = {
  status: { not: SeasonSlotStatus.CANCELLED },
} as const satisfies Prisma.SportLeagueSeasonCompetitionSlotWhereInput;

/**
 * A Season slot whose posted start is at or before `by`, whatever its status and however precise the
 * start: a bound on how far ahead a read looks.
 * Don't use for: a slot that has started or is due to (`seasonSlotDueWhere`).
 */
export function slotStartsByWhere(by: Date) {
  return { startsAt: { lte: by } } satisfies Prisma.SportLeagueSeasonCompetitionSlotWhereInput;
}

/**
 * A Season slot that is a week of its Season, which names an event with no name of its own.
 * Don't use for: a slot's kind shown or compared (`SLOT_PLAY_SELECT`).
 */
export const WEEK_SLOT_WHERE = {
  definition: { slotKind: SlotKind.WEEK },
} as const satisfies Prisma.SportLeagueSeasonCompetitionSlotWhereInput;

/**
 * A Season slot whose Games can hold a squares contest, as its definition says.
 * Don't use for: whether one Game can still take one, which its own lock and scores decide too
 * (`squaresGamesWhere`).
 */
export const SQUARES_SLOT_WHERE = {
  definition: { squaresEligible: true },
} as const satisfies Prisma.SportLeagueSeasonCompetitionSlotWhereInput;
