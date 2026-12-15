/**
 * The one reading of a slot provider mapping row as the place it names (#2442): a SEASON_PLACE row's
 * typed season type and place, or a PROVIDER_CODE row's vendor id. The database checks hold each
 * row's columns to its match type, so a row of another type, or one breaking them, names none.
 */

import { PrismaSlotProviderMatchType, type PrismaProviderSeasonType } from '@prisma/client';
import { placesByWindow, WINDOW_PLACED_MATCH_TYPES } from './slot-placement';
import { calendarWeek, compareByEnumOrder, ProviderSeasonTypeOrder, seasonPlace, vendorPlace, type CalendarWeek, type ProviderDateSpan, type ProviderEventScope, type ProviderPlace, type ProviderSeasonType } from '@poolmaster/shared/domain';
import type { RepositoryClient } from '../core/repository-client';

/** The columns of a slot provider mapping row that name its place. */
export const SLOT_PROVIDER_PLACE_SELECT = { matchType: true, providerValue: true, providerSeasonType: true, providerPlace: true } as const;

/** The match types whose rows name a place. */
export const PLACE_MATCH_TYPES: readonly PrismaSlotProviderMatchType[] = [PrismaSlotProviderMatchType.SEASON_PLACE, PrismaSlotProviderMatchType.PROVIDER_CODE];

/** The match types a feed scope reads (#2155): the ones naming a place, and the date window a feed naming none is read by. */
export const FEED_SCOPE_MATCH_TYPES: readonly PrismaSlotProviderMatchType[] = [...PLACE_MATCH_TYPES, ...WINDOW_PLACED_MATCH_TYPES];

export interface SlotProviderPlaceRow {
  matchType: PrismaSlotProviderMatchType;
  providerValue: string | null;
  providerSeasonType: PrismaProviderSeasonType | null;
  providerPlace: number | null;
}

/** The place a mapping row names; null for a row matched by name, window or week. */
export function placeOfMappingRow(row: SlotProviderPlaceRow): ProviderPlace | null {
  if (row.matchType === PrismaSlotProviderMatchType.SEASON_PLACE) {
    return row.providerSeasonType === null ? null : seasonPlace(row.providerSeasonType, row.providerPlace);
  }
  if (row.matchType === PrismaSlotProviderMatchType.PROVIDER_CODE) return row.providerValue === null ? null : vendorPlace(row.providerValue);
  return null;
}

/**
 * The season types a league mapping's SEASON_PLACE rows name, each once, in the order a season
 * plays them (#2442): the only ones its games are asked for by.
 */
export function seasonTypesOfMappings(rows: ReadonlyArray<Pick<SlotProviderPlaceRow, 'matchType' | 'providerSeasonType'>>): ProviderSeasonType[] {
  const named = new Set(rows.flatMap((row) => (row.matchType === PrismaSlotProviderMatchType.SEASON_PLACE && row.providerSeasonType !== null ? [row.providerSeasonType] : [])));
  return [...named].sort(compareByEnumOrder(ProviderSeasonTypeOrder));
}

/** The season types a league provider mapping's slot mappings name (`seasonTypesOfMappings`), in one read. */
export async function readMappedSeasonTypes(prisma: Pick<RepositoryClient, 'sportLeagueCompetitionSlotProviderMapping'>, sportLeagueProviderMappingId: string): Promise<ProviderSeasonType[]> {
  const rows = await prisma.sportLeagueCompetitionSlotProviderMapping.findMany({
    where: { sportLeagueProviderMappingId, matchType: PrismaSlotProviderMatchType.SEASON_PLACE },
    distinct: ['providerSeasonType'],
    select: { matchType: true, providerSeasonType: true },
  });
  return seasonTypesOfMappings(rows);
}

/** A span from the earliest window start to the latest window end; null for no window. */
function spanOfWindows(windows: ReadonlyArray<{ windowStartsAt: Date | null; windowEndsAt: Date | null }>): ProviderDateSpan | null {
  const set = windows.flatMap((window) => (window.windowStartsAt === null || window.windowEndsAt === null ? [] : [{ startsAt: window.windowStartsAt, endsAt: window.windowEndsAt }]));
  if (set.length === 0) return null;
  return {
    startsAt: new Date(Math.min(...set.map((window) => window.startsAt.getTime()))),
    endsAt: new Date(Math.max(...set.map((window) => window.endsAt.getTime()))),
  };
}

/**
 * An event's date window (#2155, `ProviderEventScope.dateWindow`), from its league mapping's slot
 * mapping rows with the event's Season slots of each: the span of the windows of its slots a
 * DATE_WINDOW row places, null while none has one; null when no such row reaches the event.
 */
export function dateWindowOfMappings(rows: ReadonlyArray<{
  matchType: PrismaSlotProviderMatchType;
  slot: { seasonSlots: ReadonlyArray<{ windowStartsAt: Date | null; windowEndsAt: Date | null }> };
}>): ProviderEventScope['dateWindow'] {
  const seasonSlots = rows.flatMap((row) => (placesByWindow(row.matchType) ? row.slot.seasonSlots : []));
  return seasonSlots.length === 0 ? null : { span: spanOfWindows(seasonSlots) };
}

/**
 * The window of each of an event's Season slots its league mapping places by window (#2241,
 * `ProviderEventScope.windows`), from the same slot mapping rows as `dateWindowOfMappings`: a slot
 * with no window yet is left out. Which match types place by window is `slot-placement.ts`'s rule.
 */
export function windowsOfMappings(rows: ReadonlyArray<{
  matchType: PrismaSlotProviderMatchType;
  slot: { seasonSlots: ReadonlyArray<{ id: string; windowStartsAt: Date | null; windowEndsAt: Date | null }> };
}>): ProviderEventScope['windows'] {
  return rows.flatMap((row) => (placesByWindow(row.matchType) ? row.slot.seasonSlots : []))
    .flatMap(({ id, windowStartsAt, windowEndsAt }) => (windowStartsAt === null || windowEndsAt === null
      ? []
      : [{ seasonSlotId: id, window: { startsAt: windowStartsAt, endsAt: windowEndsAt } }]));
}

/**
 * The span of a Season's date windows its league mapping places games by (#2155): from the earliest
 * start to the latest end of the windows of the Season's real slots a DATE_WINDOW mapping of that
 * league mapping places, in one read; null while none has a window. A provider whose feed names no
 * place for those games reads the Season's schedule of them in this span.
 */
export async function readSeasonDateWindow(
  prisma: Pick<RepositoryClient, 'sportLeagueSeasonCompetitionSlot'>,
  sportLeagueProviderMappingId: string,
  providerSeasonId: string,
): Promise<ProviderDateSpan | null> {
  const { _min: earliest, _max: latest } = await prisma.sportLeagueSeasonCompetitionSlot.aggregate({
    where: {
      isTestData: false,
      season: { providerMappings: { some: { sportLeagueProviderMappingId, providerSeasonId } } },
      definition: { providerMappings: { some: { sportLeagueProviderMappingId, matchType: { in: [...WINDOW_PLACED_MATCH_TYPES] } } } },
    },
    _min: { windowStartsAt: true },
    _max: { windowEndsAt: true },
  });
  return spanOfWindows([{ windowStartsAt: earliest.windowStartsAt, windowEndsAt: latest.windowEndsAt }]);
}

/**
 * A Season slot's week by the global calendar-week rule (#2142): for a slot its league mapping
 * matches by CALENDAR_WEEK, once its competition's first game is read; null otherwise. The
 * definition's week number says which week; a CALENDAR_WEEK slot with none has no week.
 */
export function calendarWeekOf(row: {
  seasonCompetition: { firstGameAt: Date | null; competition: { sportLeague: { timeZone: string } } };
  definition: { weekNumber: number | null; providerMappings: ReadonlyArray<{ matchType: PrismaSlotProviderMatchType }> };
}): CalendarWeek | null {
  const { firstGameAt } = row.seasonCompetition;
  const { weekNumber } = row.definition;
  if (firstGameAt === null || weekNumber === null) return null;
  if (!row.definition.providerMappings.some((mapping) => mapping.matchType === PrismaSlotProviderMatchType.CALENDAR_WEEK)) return null;
  return calendarWeek(firstGameAt, row.seasonCompetition.competition.sportLeague.timeZone, weekNumber);
}
