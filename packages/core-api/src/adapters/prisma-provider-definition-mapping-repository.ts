/**
 * The provider mapping rows of a sport league's definitions (#3282): slot, position, conference,
 * division and seed group. Each table's unique keys decide what is missing, so a write
 * never reads before it inserts, and writing the same rows again adds none.
 */
import { Prisma, PrismaSlotProviderMatchType } from '@prisma/client';
import type { ConferenceCodeRows, ProviderDefinitionMappingCounts, ProviderDefinitionMappingRepository, ProviderDefinitionMappingRows, RosterPositionCode, SeedGroupValueRow, SlotPlacement } from '@poolmaster/shared/db';
import { PositionProviderCodeMeaning, SlotProviderMatchType, type ProviderCode, type ProviderPlace, type ProviderSeasonType, type SlotNamePattern } from '@poolmaster/shared/domain';
import { PLACE_MATCH_TYPES, placeOfMappingRow, readMappedSeasonTypes, SLOT_PROVIDER_PLACE_SELECT } from './prisma-slot-provider-place';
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
      where: { sportLeagueId, sportLeagueProviderMapping: { providerLeagueId }, meaning: PositionProviderCodeMeaning.NAMES_POSITION },
      select: { id: true },
    });
    return row !== null;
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
