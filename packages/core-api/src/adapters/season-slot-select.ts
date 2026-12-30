/**
 * The one select and row mapping for a Season slot (#2004): what the Structure tab, an event's
 * Slots tab and an event create read of it, with its definition's key, kind, week and name, and its
 * date window (#2012).
 */
import type { Prisma } from '@prisma/client';
import { SLOT_PLACE_SELECT } from './slot-place-select';
import { DECIDED_MATCH_STATUSES, seasonSlotEndsBy, slotPeriodsOf, type SportEventRoundSlot, type SportLeagueSeasonSlot, type StartPrecision } from '@poolmaster/shared/domain';

export const SEASON_SLOT_SELECT = {
  id: true, sportLeagueCompetitionSlotId: true, startsAt: true, startsAtPrecision: true, endsAt: true, endsAtPrecision: true, locksAt: true, status: true, statusSetAt: true,
  seriesFormat: true, seriesGames: true, pairing: true, isTestData: true, label: true,
  windowStartsAt: true, windowEndsAt: true, windowStatus: true,
  definition: { select: { key: true, slotKind: true, weekNumber: true, name: true, canEndTied: true, isNeutralSite: true, squaresEligible: true, periodUnit: true, periodCount: true } },
} as const satisfies Prisma.SportLeagueSeasonCompetitionSlotSelect;

/**
 * What a slot's end is read as a time by (#3570): the end, its precision and its sport league's time
 * zone. A read that compares or orders slots by their end selects this and maps the row through
 * `slotEndsByOf`, so no view carries a day-only end's 00:00 UTC instant as a time.
 */
export const SLOT_END_SELECT = {
  endsAt: true, endsAtPrecision: true, season: { select: { sportLeague: { select: { timeZone: true } } } },
} as const satisfies Prisma.SportLeagueSeasonCompetitionSlotSelect;

/**
 * The columns `SLOT_END_SELECT` reads, written out field by field: the compiler takes a row Prisma
 * typed for one select as a row of another without comparing their fields, so a parameter typed by
 * Prisma's payload accepts a row with no time zone.
 */
interface SlotEndRow {
  endsAt: Date | null;
  endsAtPrecision: StartPrecision | null;
  season: { sportLeague: { timeZone: string } };
}

/** When the slot's play is over by (`seasonSlotEndsBy`), from a row read with `SLOT_END_SELECT`. */
export function slotEndsByOf(row: SlotEndRow): Date | null {
  return seasonSlotEndsBy(row, row.season.sportLeague.timeZone);
}

export type SeasonSlotRow = Prisma.SportLeagueSeasonCompetitionSlotGetPayload<{ select: typeof SEASON_SLOT_SELECT }>;

export function toSeasonSlot({ sportLeagueCompetitionSlotId, definition: { canEndTied: _canEndTied, isNeutralSite: _isNeutralSite, squaresEligible: _squaresEligible, periodUnit: _periodUnit, periodCount: _periodCount, ...definition }, windowStartsAt, windowEndsAt, windowStatus, ...slot }: SeasonSlotRow): SportLeagueSeasonSlot {
  return {
    ...slot,
    ...definition,
    slotDefinitionId: sportLeagueCompetitionSlotId,
    // The database check sets the three window columns together (#2012).
    window: windowStartsAt !== null && windowEndsAt !== null && windowStatus !== null
      ? { startsAt: windowStartsAt, endsAt: windowEndsAt, status: windowStatus }
      : null,
  };
}

/**
 * An event that covers a test slot, as a relation filter on its `slots` (#2004): the one database
 * form of `isTestEvent`. `some` finds test events and `none` leaves them out.
 */
export const COVERS_TEST_SLOT = { seasonSlot: { isTestData: true } } as const satisfies Prisma.SportEventSlotWhereInput;

/**
 * A round's slot through its event slot (#2006): the select a round or a match reads it with, and
 * the match of its tiebreaker game (#2048).
 */
export const ROUND_EVENT_SLOT_SELECT = {
  // Its Season competition, whose Season names a match's seed group is read with (10h.2f).
  select: { seasonSlot: { select: { ...SEASON_SLOT_SELECT, sportLeagueSeasonCompetitionId: true } }, tiebreakerGame: { select: { sportEventRoundMatchId: true } } },
} as const satisfies Prisma.SportEventSlotDefaultArgs;

/** `ROUND_EVENT_SLOT_SELECT` with the slot definition's match format, which tells a FIELD round's match from a head-to-head one. */
export const ROUND_EVENT_SLOT_WITH_FORMAT_SELECT = {
  select: {
    ...ROUND_EVENT_SLOT_SELECT.select,
    seasonSlot: { select: { ...ROUND_EVENT_SLOT_SELECT.select.seasonSlot.select, definition: { select: { ...SEASON_SLOT_SELECT.definition.select, matchFormat: true } } } },
  },
} as const satisfies Prisma.SportEventSlotDefaultArgs;

/** The slot a round is played in, as `SportEventRound.slot` and `SportEventRoundMatch.slot` carry it. */
export function toRoundSlot(eventSlot: Prisma.SportEventSlotGetPayload<typeof ROUND_EVENT_SLOT_SELECT>): SportEventRoundSlot {
  const { id, slotDefinitionId, name, slotKind, weekNumber, seriesGames, seriesFormat, pairing } = toSeasonSlot(eventSlot.seasonSlot);
  const { definition } = eventSlot.seasonSlot;
  return { seasonSlotId: id, slotDefinitionId, name, slotKind, weekNumber, seriesGames, seriesFormat, pairing, canEndTied: definition.canEndTied, isNeutralSite: definition.isNeutralSite, squaresEligible: definition.squaresEligible, periods: slotPeriodsOf(definition), tiebreakerMatchId: eventSlot.tiebreakerGame?.sportEventRoundMatchId ?? null };
}

/**
 * A match whose round is played in a FIELD slot (#2008): a golf round or a race, every
 * competitor a side. Field reads keep these apart from the head-to-head matches.
 */
export const FIELD_MATCH_WHERE = {
  sportEventRound: { eventSlot: { seasonSlot: { definition: { matchFormat: 'FIELD' } } } },
} as const satisfies Prisma.SportEventRoundMatchWhereInput;

/**
 * A round of a FIELD slot that nothing has decided yet (18.A, #3523): its FIELD Match is not
 * COMPLETED or CANCELLED, or it has none. The one predicate for it: whether a feed's call-off is
 * news (`hasUndecidedRounds`), the completed events the findings check raises
 * EVENT_ROUND_NOT_SCORED for, and the write that resolves that finding all read this.
 */
export const UNDECIDED_FIELD_ROUND_WHERE = {
  eventSlot: { seasonSlot: { definition: { matchFormat: 'FIELD' } } },
  NOT: { matches: { some: { ...FIELD_MATCH_WHERE, status: { in: [...DECIDED_MATCH_STATUSES] } } } },
} satisfies Prisma.SportEventRoundWhereInput;

/**
 * Which event plays a Season slot, as the events owner's row of it says: null while none does. A
 * reader of a Season slot joins it because it is the link alone: the id of the one row tied to the slot.
 * Don't use for: any other fact of the event or its slot, which the events owner is asked by this id.
 */
export const SLOT_EVENT_SELECT = { eventSlot: { select: { sportEventId: true } } } as const satisfies Prisma.SportLeagueSeasonCompetitionSlotSelect;

/**
 * What `inPlayOrder` (`covered-slot-order.ts`) reads of a covered Season slot: what the one play order reads
 * (`compareInPlayOrder`: its definition's place in the Season's play, its start, whether it is a
 * test slot, its id), and its event.
 */
export const COVERED_SLOT_PLAY_ORDER_SELECT = {
  id: true,
  startsAt: true,
  isTestData: true,
  definition: { select: { key: true, slotKind: true, weekNumber: true, ...SLOT_PLACE_SELECT } },
  ...SLOT_EVENT_SELECT,
} as const satisfies Prisma.SportLeagueSeasonCompetitionSlotSelect;

/**
 * What a contest read shows of each covered Season slot (#2014): its definition, competition and
 * event. The contests owner joins it to a contest (#3995): up from the covered slot to its Season
 * slot, definition and competition, and the event by its id alone (`SLOT_EVENT_SELECT`).
 */
export const COVERED_SEASON_SLOT_SELECT = {
  id: true,
  sportLeagueCompetitionSlotId: true,
  status: true,
  startsAt: true,
  endsAt: true,
  locksAt: true,
  label: true,
  isTestData: true,
  definition: {
    select: {
      ...COVERED_SLOT_PLAY_ORDER_SELECT.definition.select,
      name: true,
      competition: { select: { ...SLOT_PLACE_SELECT.competition.select, name: true } },
    },
  },
  eventSlot: COVERED_SLOT_PLAY_ORDER_SELECT.eventSlot,
} as const;

/** What a listed contest shows of a slot it covers (`ListedSeasonSlot`): what orders it, its status and its times. */
export const LISTED_SLOT_SELECT = { ...COVERED_SLOT_PLAY_ORDER_SELECT, status: true, locksAt: true } as const satisfies Prisma.SportLeagueSeasonCompetitionSlotSelect;
