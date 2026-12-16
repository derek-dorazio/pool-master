/**
 * The provider mapping rows of a sport league's definitions (#3282): slot, position, conference,
 * division and seed group. Each table's unique keys decide what is missing, so a write never
 * reads before it inserts and writing the same rows again adds none.
 */
import { PrismaSlotProviderMatchType } from '@prisma/client';
import type { LeagueMappingDefinitions, ProviderDefinitionMappingCounts, ProviderDefinitionMappingRepository, ProviderDefinitionMappingRows } from '@poolmaster/shared/db';
import { ProviderSyncKind, SlotProviderMatchType, type ProviderPlace } from '@poolmaster/shared/domain';
import type { RepositoryClient } from '../core/repository-client';
import { kindMappingOf, kindSyncSelect } from './prisma-sync-provider';

/** A slot mapping's match columns for a place: a vendor id, or a season type and the vendor's place in it. */
function placeColumns(place: ProviderPlace) {
  return place.matchType === SlotProviderMatchType.PROVIDER_CODE
    ? { matchType: PrismaSlotProviderMatchType.PROVIDER_CODE, providerValue: place.code }
    : { matchType: PrismaSlotProviderMatchType.SEASON_PLACE, providerSeasonType: place.seasonType, providerPlace: place.place };
}

export class PrismaProviderDefinitionMappingRepository implements ProviderDefinitionMappingRepository {
  constructor(private readonly prisma: Pick<RepositoryClient,
    | 'sportLeague' | 'sportLeagueCompetitionSlotProviderMapping' | 'sportLeaguePositionProviderMapping' | 'sportLeagueConferenceProviderMapping'
    | 'sportLeagueConferenceDivisionProviderMapping' | 'sportLeagueCompetitionSeedGroupProviderMapping'>) {}

  async findDefinitions(sportLeagueId: string): Promise<LeagueMappingDefinitions | null> {
    const league = await this.prisma.sportLeague.findUnique({
      where: { id: sportLeagueId },
      select: {
        id: true,
        name: true,
        syncProviders: kindSyncSelect(ProviderSyncKind.EVENTS, { id: true, providerLeagueId: true, providerLeague: { select: { provider: { select: { id: true, code: true, name: true, namesOurKeys: true } } } } }),
        competitionSlots: { select: { id: true, key: true }, orderBy: { key: 'asc' } },
        positions: { select: { id: true, code: true }, orderBy: { code: 'asc' } },
        conferences: {
          select: { id: true, code: true, divisions: { select: { id: true, conferenceId: true, code: true }, orderBy: { code: 'asc' } } },
          orderBy: { code: 'asc' },
        },
        competitions: {
          select: { seedGroups: { select: { id: true, sportLeagueCompetitionId: true, code: true }, orderBy: { code: 'asc' } } },
          orderBy: { code: 'asc' },
        },
      },
    });
    if (league === null) return null;
    const mapping = kindMappingOf(league.syncProviders);
    return {
      sportLeagueId: league.id,
      sportLeagueName: league.name,
      eventsMapping: mapping === null ? null : { id: mapping.id, providerLeagueId: mapping.providerLeagueId, provider: mapping.providerLeague.provider },
      slots: league.competitionSlots,
      positions: league.positions,
      conferences: league.conferences.map(({ id, code }) => ({ id, code })),
      divisions: league.conferences.flatMap((conference) => conference.divisions),
      seedGroups: league.competitions.flatMap((competition) => competition.seedGroups),
    };
  }

  async addMissing(target: { sportLeagueId: string; sportLeagueProviderMappingId: string }, rows: ProviderDefinitionMappingRows): Promise<ProviderDefinitionMappingCounts> {
    // One statement a kind, in turn: each is ON CONFLICT DO NOTHING over its table's unique keys.
    const slots = await this.prisma.sportLeagueCompetitionSlotProviderMapping.createMany({
      data: rows.slots.map((row) => ({ ...target, sportLeagueCompetitionSlotId: row.slotDefinitionId, ...placeColumns(row.place) })),
      skipDuplicates: true,
    });
    const positions = await this.prisma.sportLeaguePositionProviderMapping.createMany({
      data: rows.positions.map((row) => ({ ...target, sportLeaguePositionId: row.positionId, providerCode: row.providerCode })),
      skipDuplicates: true,
    });
    const conferences = await this.prisma.sportLeagueConferenceProviderMapping.createMany({
      data: rows.conferences.map((row) => ({ ...target, conferenceId: row.conferenceId, providerCode: row.providerCode })),
      skipDuplicates: true,
    });
    const divisions = await this.prisma.sportLeagueConferenceDivisionProviderMapping.createMany({
      data: rows.divisions.map((row) => ({ ...target, conferenceId: row.conferenceId, divisionId: row.divisionId, providerCode: row.providerCode })),
      skipDuplicates: true,
    });
    const seedGroups = await this.prisma.sportLeagueCompetitionSeedGroupProviderMapping.createMany({
      data: rows.seedGroups.map((row) => ({ ...target, sportLeagueCompetitionId: row.sportLeagueCompetitionId, seedGroupId: row.seedGroupId, providerValue: row.providerValue })),
      skipDuplicates: true,
    });
    return { slots: slots.count, positions: positions.count, conferences: conferences.count, divisions: divisions.count, seedGroups: seedGroups.count };
  }
}
