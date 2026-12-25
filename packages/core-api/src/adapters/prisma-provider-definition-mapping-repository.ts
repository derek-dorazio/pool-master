/**
 * The provider mapping rows of a sport league's definitions (#3282): slot, position, conference,
 * division and seed group, and an event's id at a provider naming our keys (#3288). Each table's unique keys decide what is missing, so a write never
 * reads before it inserts and writing the same rows again adds none.
 */
import { PrismaSlotProviderMatchType } from '@prisma/client';
import type { LeagueMappingDefinitions, ProviderDefinitionMappingCounts, ProviderDefinitionMappingRepository, ProviderDefinitionMappingRows, ProviderDefinitionMappingTarget } from '@poolmaster/shared/db';
import { PositionProviderCodeMeaning, ProviderSyncKind, SlotProviderMatchType, type ProviderPlace } from '@poolmaster/shared/domain';
import type { RepositoryClient } from '../core/repository-client';
import { inSyncKindOrder } from './prisma-sync-provider';
import { REAL_EVENT } from './prisma-synced-event';

/** A slot mapping's match columns for a place: a vendor id, or a season type and the vendor's place in it. */
function placeColumns(place: ProviderPlace) {
  return place.matchType === SlotProviderMatchType.PROVIDER_CODE
    ? { matchType: PrismaSlotProviderMatchType.PROVIDER_CODE, providerValue: place.code }
    : { matchType: PrismaSlotProviderMatchType.SEASON_PLACE, providerSeasonType: place.seasonType, providerPlace: place.place };
}

export class PrismaProviderDefinitionMappingRepository implements ProviderDefinitionMappingRepository {
  constructor(private readonly prisma: Pick<RepositoryClient,
    | 'sportLeague' | 'sportLeagueCompetitionSlotProviderMapping' | 'sportLeaguePositionProviderMapping' | 'sportLeagueConferenceProviderMapping'
    | 'sportLeagueConferenceDivisionProviderMapping' | 'sportLeagueCompetitionSeedGroupProviderMapping' | 'sportEventProviderMapping'
    | 'sportEventRoundMatchGame' | 'sportLeagueParticipantProviderMapping' | 'sportEventRoundMatchGameProviderMapping' | 'sportLeagueSeasonProviderMapping'>) {}

  async findDefinitions(sportLeagueId: string): Promise<LeagueMappingDefinitions | null> {
    const [league, games] = await Promise.all([this.prisma.sportLeague.findUnique({
      where: { id: sportLeagueId },
      select: {
        id: true,
        name: true,
        syncProviders: { select: { syncKind: true, sportLeagueProviderMapping: { select: { id: true, providerLeagueId: true, providerLeague: { select: { provider: { select: { id: true, code: true, name: true, namesOurKeys: true } } } } } } } },
        // An event its events provider names by an id of its own; a Season slate's events have none
        // (#2338). Real ones only: a test event's ids are written by its load alone (#3290).
        sportEvents: { where: { providerMappings: { some: { sportLeagueProviderMapping: { syncKinds: { some: { syncKind: ProviderSyncKind.EVENTS } } } } }, ...REAL_EVENT }, select: { id: true }, orderBy: { id: 'asc' } },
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
        participants: { select: { id: true, participantType: true, providerMappings: { select: { providerId: true } } }, orderBy: { id: 'asc' } },
        seasons: { select: { id: true }, orderBy: { id: 'asc' } },
      },
    }),
    // A moved Game's place is its newer one's. A test event's Games are left to its load (#3290).
    this.prisma.sportEventRoundMatchGame.findMany({ where: { match: { sportEvent: { sportLeagueId, ...REAL_EVENT } }, movedToGameId: null }, select: { id: true }, orderBy: { id: 'asc' } })]);
    if (league === null) return null;
    const syncMappings = new Map(inSyncKindOrder(league.syncProviders).map(({ sportLeagueProviderMapping: mapping }) => [mapping.id, { id: mapping.id, providerLeagueId: mapping.providerLeagueId, provider: mapping.providerLeague.provider }]));
    return {
      sportLeagueId: league.id,
      sportLeagueName: league.name,
      syncMappings: [...syncMappings.values()],
      sportEventIds: league.sportEvents.map((event) => event.id),
      participants: league.participants.map(({ id, participantType, providerMappings }) => ({ id, participantType, heldAtProviderIds: [...new Set(providerMappings.map((mapping) => mapping.providerId))] })),
      gameIds: games.map((game) => game.id),
      seasonIds: league.seasons.map((season) => season.id),
      slots: league.competitionSlots,
      positions: league.positions,
      conferences: league.conferences.map(({ id, code }) => ({ id, code })),
      divisions: league.conferences.flatMap((conference) => conference.divisions),
      seedGroups: league.competitions.flatMap((competition) => competition.seedGroups),
    };
  }

  async addMissing(sportLeagueId: string, targets: readonly ProviderDefinitionMappingTarget[], rows: ProviderDefinitionMappingRows): Promise<ProviderDefinitionMappingCounts> {
    // One statement a kind for every target, in turn: each is ON CONFLICT DO NOTHING over its table's unique keys.
    const under = <Row, Data>(kindRows: readonly Row[], toData: (row: Row, at: { sportLeagueId: string; sportLeagueProviderMappingId: string }) => Data): Data[] =>
      targets.flatMap(({ sportLeagueProviderMappingId }) => kindRows.map((row) => toData(row, { sportLeagueId, sportLeagueProviderMappingId })));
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
    // An event holds one id per provider: one it already has there is left as it is.
    const events = await this.prisma.sportEventProviderMapping.createMany({
      data: targets.flatMap(({ sportLeagueProviderMappingId, providerRowId }) => rows.events.map((row) => ({ sportEventId: row.sportEventId, providerId: providerRowId, sportLeagueProviderMappingId, externalId: row.externalId }))),
      skipDuplicates: true,
    });
    // A participant holds an id at each provider it was made or mapped at: one already held there is left as it is.
    const participants = await this.prisma.sportLeagueParticipantProviderMapping.createMany({
      data: targets.flatMap(({ providerRowId }) => rows.participants
        .filter((row) => !row.heldAtProviderIds.includes(providerRowId))
        .map((row) => ({ participantId: row.participantId, sportLeagueId, participantType: row.participantType, providerId: providerRowId, externalId: row.externalId }))),
      skipDuplicates: true,
    });
    // A Game holds one id per mapping: one it holds already there is left as it is.
    const games = await this.prisma.sportEventRoundMatchGameProviderMapping.createMany({
      data: under(rows.games, (row, at) => ({ ...at, sportEventRoundMatchGameId: row.gameId, externalId: row.externalId })),
      skipDuplicates: true,
    });
    // A Season holds one id per mapping: one a root admin gave it there already is left as it is.
    const seasons = await this.prisma.sportLeagueSeasonProviderMapping.createMany({
      data: under(rows.seasons, (row, at) => ({ ...at, sportLeagueSeasonId: row.sportLeagueSeasonId, providerSeasonId: row.providerSeasonId })),
      skipDuplicates: true,
    });
    return {
      slots: slots.count, positions: positions.count, conferences: conferences.count, divisions: divisions.count, seedGroups: seedGroups.count,
      events: events.count, participants: participants.count, games: games.count, seasons: seasons.count,
    };
  }
}
