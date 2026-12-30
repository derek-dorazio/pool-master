/**
 * The one reading of a slot provider mapping row as the place it names (#2442): a SEASON_PLACE row's
 * typed season type and place, or a PROVIDER_CODE row's vendor id. The database checks hold each
 * row's columns to its match type, so a row of another type, or one breaking them, names none.
 */

import { PrismaSlotProviderMatchType, type PrismaProviderSeasonType } from '@prisma/client';
import { WINDOW_PLACED_MATCH_TYPES } from './slot-placement';
import { compareByEnumOrder, ProviderSeasonTypeOrder, seasonPlace, vendorPlace, type ProviderDateSpan, type ProviderPlace, type ProviderSeasonType } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';

/** The columns of a slot provider mapping row that name its place. */
export const SLOT_PROVIDER_PLACE_SELECT = { matchType: true, providerValue: true, providerSeasonType: true, providerPlace: true } as const;

/** The match types whose rows name a place. */
export const PLACE_MATCH_TYPES: readonly PrismaSlotProviderMatchType[] = [PrismaSlotProviderMatchType.SEASON_PLACE, PrismaSlotProviderMatchType.PROVIDER_CODE];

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
function seasonTypesOfMappings(rows: ReadonlyArray<Pick<SlotProviderPlaceRow, 'matchType' | 'providerSeasonType'>>): ProviderSeasonType[] {
  const named = new Set(rows.flatMap((row) => (row.matchType === PrismaSlotProviderMatchType.SEASON_PLACE && row.providerSeasonType !== null ? [row.providerSeasonType] : [])));
  return [...named].sort(compareByEnumOrder(ProviderSeasonTypeOrder));
}

/** The season types a league provider mapping's slot mappings name (`seasonTypesOfMappings`), in one read. */
export async function readMappedSeasonTypes(prisma: ClientFor<'ingestion'>, sportLeagueProviderMappingId: string): Promise<ProviderSeasonType[]> {
  const rows = await prisma.sportLeagueCompetitionSlotProviderMapping.findMany({
    where: { sportLeagueProviderMappingId, matchType: PrismaSlotProviderMatchType.SEASON_PLACE },
    distinct: ['providerSeasonType'],
    select: { matchType: true, providerSeasonType: true },
  });
  return seasonTypesOfMappings(rows);
}

/** A span from the earliest window start to the latest window end; null for no window. */
export function spanOfWindows(set: readonly ProviderDateSpan[]): ProviderDateSpan | null {
  if (set.length === 0) return null;
  return {
    startsAt: new Date(Math.min(...set.map((window) => window.startsAt.getTime()))),
    endsAt: new Date(Math.max(...set.map((window) => window.endsAt.getTime()))),
  };
}

/**
 * The span of a Season's date windows its league mapping places games by (#2155): from the earliest
 * start to the latest end of the windows of the Season's real slots a DATE_WINDOW mapping of that
 * league mapping places, in one read; null while none has a window. A provider whose feed names no
 * place for those games reads the Season's schedule of them in this span.
 */
export async function readSeasonDateWindow(
  prisma: ClientFor<'sportCatalog'>,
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
  return earliest.windowStartsAt === null || latest.windowEndsAt === null ? null : { startsAt: earliest.windowStartsAt, endsAt: latest.windowEndsAt };
}
