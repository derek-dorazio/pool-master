/**
 * The provider mapping rows of a sport league's definitions (#3282): slot, position, conference,
 * division and seed group. Each table's unique keys decide what is missing, so a write
 * never reads before it inserts, and writing the same rows again adds none.
 */
import { PrismaSlotProviderMatchType } from '@prisma/client';
import type { ProviderDefinitionMappingCounts, ProviderDefinitionMappingRepository, ProviderDefinitionMappingRows } from '@poolmaster/shared/db';
import { PositionProviderCodeMeaning, SlotProviderMatchType, type ProviderPlace } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';

/** A slot mapping's match columns for a place: a vendor id, or a season type and the vendor's place in it. */
function placeColumns(place: ProviderPlace) {
  return place.matchType === SlotProviderMatchType.PROVIDER_CODE
    ? { matchType: PrismaSlotProviderMatchType.PROVIDER_CODE, providerValue: place.code }
    : { matchType: PrismaSlotProviderMatchType.SEASON_PLACE, providerSeasonType: place.seasonType, providerPlace: place.place };
}

export class PrismaProviderDefinitionMappingRepository implements ProviderDefinitionMappingRepository {
  constructor(private readonly prisma: ClientFor<'ingestion'>) {}

  async addMissing(sportLeagueId: string, sportLeagueProviderMappingIds: readonly string[], rows: ProviderDefinitionMappingRows): Promise<ProviderDefinitionMappingCounts> {
    // One statement a kind for every mapping, in turn: each is ON CONFLICT DO NOTHING over its table's unique keys.
    const under = <Row, Data>(kindRows: readonly Row[], toData: (row: Row, at: { sportLeagueId: string; sportLeagueProviderMappingId: string }) => Data): Data[] =>
      sportLeagueProviderMappingIds.flatMap((sportLeagueProviderMappingId) => kindRows.map((row) => toData(row, { sportLeagueId, sportLeagueProviderMappingId })));
    const slots = await this.prisma.sportLeagueCompetitionSlotProviderMapping.createMany({
      data: under(rows.slots, (row, at) => ({ ...at, sportLeagueCompetitionSlotId: row.slotDefinitionId, ...placeColumns(row.place) })),
      skipDuplicates: true,
    });
    const positions = await this.prisma.sportLeaguePositionProviderMapping.createMany({
      data: under(rows.positions, (row, at) => ({ ...at, meaning: PositionProviderCodeMeaning.NAMES_POSITION, sportLeaguePositionId: row.positionId, providerCode: row.providerCode })),
      skipDuplicates: true,
    });
    const conferences = await this.prisma.sportLeagueConferenceProviderMapping.createMany({
      data: under(rows.conferences, (row, at) => ({ ...at, conferenceId: row.conferenceId, providerCode: row.providerCode })),
      skipDuplicates: true,
    });
    const divisions = await this.prisma.sportLeagueConferenceDivisionProviderMapping.createMany({
      data: under(rows.divisions, (row, at) => ({ ...at, conferenceId: row.conferenceId, divisionId: row.divisionId, providerCode: row.providerCode })),
      skipDuplicates: true,
    });
    const seedGroups = await this.prisma.sportLeagueCompetitionSeedGroupProviderMapping.createMany({
      data: under(rows.seedGroups, (row, at) => ({ ...at, sportLeagueCompetitionId: row.sportLeagueCompetitionId, seedGroupId: row.seedGroupId, providerValue: row.providerValue })),
      skipDuplicates: true,
    });
    return { slots: slots.count, positions: positions.count, conferences: conferences.count, divisions: divisions.count, seedGroups: seedGroups.count };
  }
}
