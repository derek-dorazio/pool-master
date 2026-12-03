/**
 * The one reading of a slot provider mapping row as the place it names (#2442): a SEASON_PLACE row's
 * typed season type and place, or a PROVIDER_CODE row's vendor id. The database checks hold each
 * row's columns to its match type, so a row of another type, or one breaking them, names none.
 */

import { PrismaSlotProviderMatchType, type PrismaClient, type PrismaProviderSeasonType } from '@prisma/client';
import { compareByEnumOrder, ProviderSeasonTypeOrder, seasonPlace, vendorPlace, type ProviderPlace, type ProviderSeasonType } from '@poolmaster/shared/domain';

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
export function seasonTypesOfMappings(rows: ReadonlyArray<Pick<SlotProviderPlaceRow, 'matchType' | 'providerSeasonType'>>): ProviderSeasonType[] {
  const named = new Set(rows.flatMap((row) => (row.matchType === PrismaSlotProviderMatchType.SEASON_PLACE && row.providerSeasonType !== null ? [row.providerSeasonType] : [])));
  return [...named].sort(compareByEnumOrder(ProviderSeasonTypeOrder));
}

/** The season types a league provider mapping's slot mappings name (`seasonTypesOfMappings`), in one read. */
export async function readMappedSeasonTypes(prisma: Pick<PrismaClient, 'sportLeagueCompetitionSlotProviderMapping'>, sportLeagueProviderMappingId: string): Promise<ProviderSeasonType[]> {
  const rows = await prisma.sportLeagueCompetitionSlotProviderMapping.findMany({
    where: { sportLeagueProviderMappingId, matchType: PrismaSlotProviderMatchType.SEASON_PLACE },
    distinct: ['providerSeasonType'],
    select: { matchType: true, providerSeasonType: true },
  });
  return seasonTypesOfMappings(rows);
}
