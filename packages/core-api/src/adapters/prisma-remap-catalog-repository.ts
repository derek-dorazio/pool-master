/** Prisma adapter for RemapCatalogRepository (#3994): a league's provider mappings and what they name of its Seasons and slots. */
import type { Prisma } from '@prisma/client';
import type { RemapCatalogRepository, RemapCatalogValues, RemapConfirmedGameRow, RemapMappingRow } from '@poolmaster/shared/db';
import type { ClientFor } from '../composition/model-owners';

export class PrismaRemapCatalogRepository implements RemapCatalogRepository {
  constructor(private readonly prisma: ClientFor<'sportCatalog'>) {}

  async findMapping(sportLeagueId: string, mappingId: string): Promise<RemapMappingRow | null> {
    return this.findMappingWhere({ id: mappingId, sportLeagueId });
  }

  async findMappingOfProviderLeague(sportLeagueId: string, providerLeagueId: string): Promise<RemapMappingRow | null> {
    return this.findMappingWhere({ providerLeagueId, sportLeagueId });
  }

  private async findMappingWhere(where: Prisma.SportLeagueProviderMappingWhereInput): Promise<RemapMappingRow | null> {
    const row = await this.prisma.sportLeagueProviderMapping.findFirst({
      where,
      select: { id: true, providerLeagueId: true, sportLeagueId: true, sportLeague: { select: { name: true, timeZone: true, sport: { select: { sport: true } } } } },
    });
    if (row === null) return null;
    const { sportLeague: { name, timeZone, sport }, ...mapping } = row;
    return { ...mapping, sportLeague: { name, timeZone, sport: sport.sport } };
  }

  async findMappingId(sportLeagueId: string, providerLeagueId: string): Promise<string | null> {
    const row = await this.prisma.sportLeagueProviderMapping.findUnique({ where: { sportLeagueId_providerLeagueId: { sportLeagueId, providerLeagueId } }, select: { id: true } });
    return row?.id ?? null;
  }

  async findSeasonIds(sportLeagueId: string): Promise<string[]> {
    const seasons = await this.prisma.sportLeagueSeason.findMany({ where: { sportLeagueId }, select: { id: true }, orderBy: { id: 'asc' } });
    return seasons.map((season) => season.id);
  }

  async findProviderSeasonIds(mappingId: string, sportLeagueSeasonIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (sportLeagueSeasonIds.length === 0) return new Map();
    const rows = await this.prisma.sportLeagueSeasonProviderMapping.findMany({
      where: { sportLeagueProviderMappingId: mappingId, sportLeagueSeasonId: { in: [...sportLeagueSeasonIds] } },
      select: { sportLeagueSeasonId: true, providerSeasonId: true },
    });
    return new Map(rows.map((row) => [row.sportLeagueSeasonId, row.providerSeasonId]));
  }

  async findValuesAt(sportLeagueId: string, mappingIds: readonly [string, string]): Promise<RemapCatalogValues> {
    const where = { sportLeagueId, sportLeagueProviderMappingId: { in: [...mappingIds] } };
    const [seasons, formats, sessionTypes] = await Promise.all([
      this.prisma.sportLeagueSeasonProviderMapping.findMany({ where, select: { sportLeagueProviderMappingId: true, providerSeasonId: true, sportLeagueSeasonId: true } }),
      this.prisma.sportLeagueProviderMappingScoredFormat.findMany({ where, select: { sportLeagueProviderMappingId: true, format: true } }),
      this.prisma.sportLeagueProviderSessionTypeMapping.findMany({ where, select: { sportLeagueProviderMappingId: true, providerSessionType: true } }),
    ]);
    return { seasons, formats, sessionTypes };
  }

  async findConfirmedGames(sportLeagueId: string, mappingId: string, sportLeagueSeasonIds: readonly string[]): Promise<RemapConfirmedGameRow[]> {
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.findMany({
      where: { sportLeagueId, sportLeagueProviderMappingId: mappingId, seasonSlot: { sportLeagueSeasonId: { in: [...sportLeagueSeasonIds] } } },
      select: { sportLeagueSeasonCompetitionSlotId: true, externalId: true, seasonSlot: { select: { sportLeagueSeasonId: true } } },
      orderBy: [{ sportLeagueSeasonCompetitionSlotId: 'asc' }, { externalId: 'asc' }],
    });
    return rows.map((row) => ({ seasonSlotId: row.sportLeagueSeasonCompetitionSlotId, sportLeagueSeasonId: row.seasonSlot.sportLeagueSeasonId, currentExternalId: row.externalId }));
  }

  async findConfirmedIds(sportLeagueId: string, mappingId: string, externalIds: readonly string[]): Promise<ReadonlySet<string>> {
    if (externalIds.length === 0) return new Set();
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.findMany({
      where: { sportLeagueId, sportLeagueProviderMappingId: mappingId, externalId: { in: [...externalIds] } },
      select: { externalId: true },
    });
    return new Set(rows.map((row) => row.externalId));
  }

  async confirmGames(to: { sportLeagueId: string; mappingId: string }, games: ReadonlyArray<{ seasonSlotId: string; externalId: string }>): Promise<void> {
    await this.prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.createMany({
      data: games.map((game) => ({ sportLeagueId: to.sportLeagueId, sportLeagueSeasonCompetitionSlotId: game.seasonSlotId, sportLeagueProviderMappingId: to.mappingId, externalId: game.externalId })),
      skipDuplicates: true,
    });
  }
}
