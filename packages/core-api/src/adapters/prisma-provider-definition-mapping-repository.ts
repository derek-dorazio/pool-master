/**
 * The provider mapping rows of a sport league's definitions (#3282): slot, position, conference,
 * division and seed group. Each table's unique keys decide what is missing, so a write
 * never reads before it inserts, and writing the same rows again adds none.
 */
import { Prisma, PrismaSlotProviderMatchType } from '@prisma/client';
import type { ConferenceCodeRows, LeaguePositionCode, LeagueSlotValue, ProviderDefinitionMappingCounts, ProviderDefinitionMappingRepository, ProviderDefinitionMappingRows, ProviderDefinitionValues, RosterPositionCode, SeedGroupValueRow, SlotPlacement } from '@poolmaster/shared/db';
import { PositionProviderCodeMeaning, ProviderSyncKind, SlotProviderMatchType, type ProviderCode, type ProviderPlace, type ProviderSeasonType, type SlotNamePattern } from '@poolmaster/shared/domain';
import { PLACE_MATCH_TYPES, placeOfMappingRow, readMappedSeasonTypes, SLOT_PROVIDER_PLACE_SELECT } from './prisma-slot-provider-place';
import { NAMES_POSITION_WHERE, ROSTER_SYNC_RUNS_WHERE } from './prisma-sync-kinds-run';
import { CONFIRMED_GAMES_MATCH_TYPES, placesByConfirmedGames, placesByWindow, WINDOW_PLACED_MATCH_TYPES } from './slot-placement';
import type { ClientFor } from '../composition/model-owners';
import { mayFailOnConstraint } from '../core/unit-of-work';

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

  async findValuesAt(sportLeagueId: string, mappingIds: readonly [string, string]): Promise<ProviderDefinitionValues> {
    const where = { sportLeagueId, sportLeagueProviderMappingId: { in: [...mappingIds] } };
    const [positions, conferences, divisions, seedGroups, slots] = await Promise.all([
      // The database's check holds a position's id on each row that names one.
      this.prisma.sportLeaguePositionProviderMapping.findMany({ where: { ...where, meaning: PositionProviderCodeMeaning.NAMES_POSITION, sportLeaguePositionId: { not: null } }, select: { sportLeagueProviderMappingId: true, providerCode: true, sportLeaguePositionId: true } }),
      this.prisma.sportLeagueConferenceProviderMapping.findMany({ where, select: { sportLeagueProviderMappingId: true, providerCode: true, conferenceId: true } }),
      this.prisma.sportLeagueConferenceDivisionProviderMapping.findMany({ where, select: { sportLeagueProviderMappingId: true, providerCode: true, divisionId: true } }),
      this.prisma.sportLeagueCompetitionSeedGroupProviderMapping.findMany({ where, select: { sportLeagueProviderMappingId: true, providerValue: true, seedGroupId: true } }),
      this.prisma.sportLeagueCompetitionSlotProviderMapping.findMany({ where, select: { sportLeagueProviderMappingId: true, providerValue: true, providerSeasonType: true, providerPlace: true, sportLeagueCompetitionSlotId: true } }),
    ]);
    return {
      positions: positions.flatMap(({ sportLeagueProviderMappingId, providerCode, sportLeaguePositionId }) => (sportLeaguePositionId === null ? [] : [{ sportLeagueProviderMappingId, providerValue: providerCode, definitionId: sportLeaguePositionId }])),
      conferences: conferences.map(({ sportLeagueProviderMappingId, providerCode, conferenceId }) => ({ sportLeagueProviderMappingId, providerValue: providerCode, definitionId: conferenceId })),
      divisions: divisions.map(({ sportLeagueProviderMappingId, providerCode, divisionId }) => ({ sportLeagueProviderMappingId, providerValue: providerCode, definitionId: divisionId })),
      seedGroups: seedGroups.map(({ sportLeagueProviderMappingId, providerValue, seedGroupId }) => ({ sportLeagueProviderMappingId, providerValue, definitionId: seedGroupId })),
      slots: slots.map(({ sportLeagueProviderMappingId, providerValue, providerSeasonType, providerPlace, sportLeagueCompetitionSlotId }) => ({
        sportLeagueProviderMappingId,
        providerValue,
        providerSeasonPlace: providerSeasonType === null ? null : { seasonType: providerSeasonType, place: providerPlace },
        definitionId: sportLeagueCompetitionSlotId,
      })),
    };
  }

  async findPositionCodes(sportLeagueProviderMappingId: string): Promise<RosterPositionCode[]> {
    const rows = await this.prisma.sportLeaguePositionProviderMapping.findMany({
      where: { sportLeagueProviderMappingId },
      select: { providerCode: true, meaning: true, sportLeaguePositionId: true },
    });
    return rows.map((row): RosterPositionCode => {
      if (row.meaning === PositionProviderCodeMeaning.STATES_NO_POSITION) return { providerCode: row.providerCode, meaning: PositionProviderCodeMeaning.STATES_NO_POSITION };
      // The database check holds the position set exactly when the code names one.
      if (row.sportLeaguePositionId === null) throw new Error(`Position code ${row.providerCode} names a position but has none.`);
      return { providerCode: row.providerCode, meaning: PositionProviderCodeMeaning.NAMES_POSITION, sportLeaguePositionId: row.sportLeaguePositionId };
    });
  }

  async namesPosition(sportLeagueId: string, providerLeagueId: string): Promise<boolean> {
    const row = await this.prisma.sportLeaguePositionProviderMapping.findFirst({
      where: { sportLeagueId, sportLeagueProviderMapping: { providerLeagueId }, ...NAMES_POSITION_WHERE },
      select: { id: true },
    });
    return row !== null;
  }

  async findLeaguesSyncingRoster(): Promise<Set<string>> {
    const rows = await this.prisma.sportLeaguePositionProviderMapping.groupBy({ by: ['sportLeagueId'], where: ROSTER_SYNC_RUNS_WHERE });
    return new Set(rows.map((row) => row.sportLeagueId));
  }

  async findLeaguesNamingPositions(sportLeagueProviderMappingIds: readonly string[]): Promise<Set<string>> {
    if (sportLeagueProviderMappingIds.length === 0) return new Set();
    const rows = await this.prisma.sportLeaguePositionProviderMapping.findMany({
      where: { sportLeagueProviderMappingId: { in: [...sportLeagueProviderMappingIds] }, ...NAMES_POSITION_WHERE },
      select: { sportLeagueId: true },
      distinct: ['sportLeagueId'],
    });
    return new Set(rows.map((row) => row.sportLeagueId));
  }

  async findSlotValuesOfLeague(sportLeagueId: string): Promise<LeagueSlotValue[]> {
    const rows = await this.prisma.sportLeagueCompetitionSlotProviderMapping.findMany({
      where: { sportLeagueId },
      select: { id: true, sportLeagueCompetitionSlotId: true, sportLeagueProviderMappingId: true, matchType: true, providerValue: true, providerSeasonType: true, providerPlace: true },
    });
    return rows.map(({ sportLeagueCompetitionSlotId, providerSeasonType, providerPlace, ...row }) => ({
      ...row,
      slotDefinitionId: sportLeagueCompetitionSlotId,
      providerSeasonPlace: providerSeasonType === null ? null : { seasonType: providerSeasonType, place: providerPlace },
    }));
  }

  async findPositionCodesOfLeague(sportLeagueId: string): Promise<LeaguePositionCode[]> {
    const rows = await this.prisma.sportLeaguePositionProviderMapping.findMany({ where: { sportLeagueId, sportLeaguePositionId: { not: null } }, select: { sportLeaguePositionId: true, providerCode: true, sportLeagueProviderMappingId: true } });
    return rows.flatMap(({ sportLeaguePositionId, ...code }) => (sportLeaguePositionId === null ? [] : [{ ...code, positionId: sportLeaguePositionId }]));
  }

  async findConferenceCodesOfLeague(sportLeagueId: string): Promise<ConferenceCodeRows> {
    const [conferences, divisions] = await Promise.all([
      this.prisma.sportLeagueConferenceProviderMapping.findMany({ where: { sportLeagueId }, select: { conferenceId: true, providerCode: true, sportLeagueProviderMappingId: true } }),
      this.prisma.sportLeagueConferenceDivisionProviderMapping.findMany({ where: { sportLeagueId }, select: { divisionId: true, providerCode: true, sportLeagueProviderMappingId: true } }),
    ]);
    return { conferences, divisions };
  }

  async findConferenceCodes(sportLeagueId: string, providerCode: ProviderCode): Promise<ConferenceCodeRows> {
    const atProvider = { sportLeagueId, sportLeagueProviderMapping: { providerLeague: { provider: { code: providerCode } } } };
    const [conferences, divisions] = await Promise.all([
      this.prisma.sportLeagueConferenceProviderMapping.findMany({ where: atProvider, select: { conferenceId: true, providerCode: true, sportLeagueProviderMappingId: true } }),
      this.prisma.sportLeagueConferenceDivisionProviderMapping.findMany({ where: atProvider, select: { divisionId: true, providerCode: true, sportLeagueProviderMappingId: true } }),
    ]);
    return { conferences, divisions };
  }

  async findSeedGroupValues(sportLeagueProviderMappingId: string): Promise<SeedGroupValueRow[]> {
    return this.prisma.sportLeagueCompetitionSeedGroupProviderMapping.findMany({ where: { sportLeagueProviderMappingId }, select: { providerValue: true, seedGroupId: true, sportLeagueCompetitionId: true } });
  }

  async findSlotPlacements(sportLeagueProviderMappingId: string): Promise<ReadonlyMap<string, SlotPlacement>> {
    const rows = await this.prisma.sportLeagueCompetitionSlotProviderMapping.findMany({
      where: { sportLeagueProviderMappingId, matchType: { in: [...PLACE_MATCH_TYPES, ...WINDOW_PLACED_MATCH_TYPES, ...CONFIRMED_GAMES_MATCH_TYPES, PrismaSlotProviderMatchType.CALENDAR_WEEK] } },
      select: { sportLeagueCompetitionSlotId: true, ...SLOT_PROVIDER_PLACE_SELECT },
    });
    // A slot has one row other than NAME_PATTERN per provider mapping (the mappings' partial unique key).
    return new Map(rows.map((row) => [row.sportLeagueCompetitionSlotId, {
      place: placeOfMappingRow(row),
      byWindow: placesByWindow(row.matchType),
      byConfirmedGames: placesByConfirmedGames(row.matchType),
      byCalendarWeek: row.matchType === PrismaSlotProviderMatchType.CALENDAR_WEEK,
    }] as const));
  }

  findSeasonTypes(sportLeagueProviderMappingId: string): Promise<ProviderSeasonType[]> {
    return readMappedSeasonTypes(this.prisma, sportLeagueProviderMappingId);
  }

  async findPlacedByCalendarWeek(sportLeagueProviderMappingId: string): Promise<string[]> {
    const rows = await this.prisma.sportLeagueCompetitionSlotProviderMapping.findMany({
      where: { sportLeagueProviderMappingId, matchType: PrismaSlotProviderMatchType.CALENDAR_WEEK },
      select: { sportLeagueCompetitionSlotId: true },
    });
    return rows.map((row) => row.sportLeagueCompetitionSlotId);
  }

  async findEventsPlacements(slotDefinitionIds: readonly string[]): Promise<ReadonlyMap<string, Pick<SlotPlacement, 'byWindow' | 'byConfirmedGames'>>> {
    if (slotDefinitionIds.length === 0) return new Map();
    const rows = await this.prisma.sportLeagueCompetitionSlotProviderMapping.findMany({
      where: {
        sportLeagueCompetitionSlotId: { in: [...new Set(slotDefinitionIds)] },
        matchType: { in: [...WINDOW_PLACED_MATCH_TYPES, ...CONFIRMED_GAMES_MATCH_TYPES] },
        sportLeagueProviderMapping: { syncKinds: { some: { syncKind: ProviderSyncKind.EVENTS } } },
      },
      select: { sportLeagueCompetitionSlotId: true, matchType: true },
    });
    // A mapping has one row for a definition other than names, and one mapping is read per league.
    return new Map(rows.map((row) => [row.sportLeagueCompetitionSlotId, { byWindow: placesByWindow(row.matchType), byConfirmedGames: placesByConfirmedGames(row.matchType) }] as const));
  }

  async findPlacedByConfirmedGames(slotDefinitionIds: readonly string[], providerCode: ProviderCode): Promise<ReadonlySet<string>> {
    if (slotDefinitionIds.length === 0) return new Set();
    const rows = await this.prisma.sportLeagueCompetitionSlotProviderMapping.findMany({
      where: {
        sportLeagueCompetitionSlotId: { in: [...new Set(slotDefinitionIds)] },
        matchType: { in: [...CONFIRMED_GAMES_MATCH_TYPES] },
        sportLeagueProviderMapping: { providerLeague: { provider: { code: providerCode } } },
      },
      select: { sportLeagueCompetitionSlotId: true },
      distinct: ['sportLeagueCompetitionSlotId'],
    });
    return new Set(rows.map((row) => row.sportLeagueCompetitionSlotId));
  }

  async findPlacedByWindow(sportLeagueProviderMappingId: string, slotDefinitionIds: readonly string[]): Promise<ReadonlySet<string>> {
    if (slotDefinitionIds.length === 0) return new Set();
    const rows = await this.prisma.sportLeagueCompetitionSlotProviderMapping.findMany({
      where: { sportLeagueProviderMappingId, sportLeagueCompetitionSlotId: { in: [...new Set(slotDefinitionIds)] }, matchType: { in: [...WINDOW_PLACED_MATCH_TYPES] } },
      select: { sportLeagueCompetitionSlotId: true },
    });
    return new Set(rows.map((row) => row.sportLeagueCompetitionSlotId));
  }

  async isPlacedByConfirmedGames(sportLeagueProviderMappingId: string, slotDefinitionId: string): Promise<boolean> {
    const row = await this.prisma.sportLeagueCompetitionSlotProviderMapping.findFirst({
      where: { sportLeagueProviderMappingId, sportLeagueCompetitionSlotId: slotDefinitionId, matchType: { in: [...CONFIRMED_GAMES_MATCH_TYPES] } },
      select: { id: true },
    });
    return row !== null;
  }

  async findSlotNamePatterns(sportLeagueProviderMappingId: string): Promise<SlotNamePattern[]> {
    const rows = await this.prisma.sportLeagueCompetitionSlotProviderMapping.findMany({
      where: { sportLeagueProviderMappingId, matchType: PrismaSlotProviderMatchType.NAME_PATTERN, providerValue: { not: null } },
      select: { sportLeagueCompetitionSlotId: true, providerValue: true },
      orderBy: { providerValue: 'asc' },
    });
    return rows.flatMap((row) => (row.providerValue === null ? [] : [{ slotDefinitionId: row.sportLeagueCompetitionSlotId, pattern: row.providerValue }]));
  }

  async addSlotNamePattern(input: { sportLeagueId: string; sportLeagueProviderMappingId: string; slotDefinitionId: string; pattern: string }): Promise<'ADDED' | 'TAKEN'> {
    try {
      await mayFailOnConstraint(() => this.prisma.sportLeagueCompetitionSlotProviderMapping.create({
        data: {
          sportLeagueId: input.sportLeagueId,
          sportLeagueCompetitionSlotId: input.slotDefinitionId,
          sportLeagueProviderMappingId: input.sportLeagueProviderMappingId,
          matchType: PrismaSlotProviderMatchType.NAME_PATTERN,
          providerValue: input.pattern,
        },
        select: { id: true },
      }));
      return 'ADDED';
    } catch (error) {
      // The mappings' unique key on provider mapping, match type and value.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return 'TAKEN';
      throw error;
    }
  }
}
