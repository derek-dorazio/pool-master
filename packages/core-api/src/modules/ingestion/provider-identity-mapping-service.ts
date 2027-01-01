/**
 * The identity mapping action (#3282): for a league some sync of which reads a provider naming our
 * own keys (`Provider.namesOurKeys`), writes there the provider mapping row of each of the league's
 * slot definitions, positions, conferences, divisions and seed groups, whose provider value is the
 * definition's own key or code, and the id of each of its Seasons, events, participants and Games,
 * which is its own id (#3288). A test event's and its Games' ids are left to its load: a test event
 * is not a standing thing of the league, and one made by hand holds no id, so no sync feeds it
 * (#3290; the skip reads `REAL_EVENT`). A licensed feed's rows carry the feed's values and are set another
 * way; this is the mapping tables' first caller, and supplies only the values. A provider switch's
 * re-map onto a provider naming our keys writes the same rows through `applyAt`, so the switch has
 * nothing to match (#3288 slice c3).
 *
 * Calling it again adds only what is missing, so a definition added to the league later is mapped
 * by running it again, from the unmapped-value finding it raised.
 */
import type { FastifyBaseLogger } from 'fastify';
import type {
  LeagueMappingDefinitions,
  ProviderDefinitionMappingCounts,
  ProviderDefinitionMappingRepository,
  ProviderDefinitionMappingRows,
  ProviderDefinitionMappingTarget,
  SportEventRepository,
  SportEventRoundMatchGameRepository,
  SportLeagueParticipantProviderMappingRepository,
  SportLeagueSeasonRepository,
  ProviderSyncFindingKindDefinitionReader,
} from '@poolmaster/shared/db';
import { isIdentityMappedValueKind, ProviderSyncFindingKind, SlotProviderMatchType, type IdentityMappedValueKind, providerRowOf, type ProviderRowRef } from '@poolmaster/shared/domain';
import type { ProviderSyncFindingService } from './findings/provider-sync-finding-service';
import type { SportLeagueSyncReads } from '../sport-catalog/sport-league-sync-reader';

type ProviderIdentityMappingErrorCode = 'SPORT_LEAGUE_NOT_FOUND' | 'SPORT_LEAGUE_NOT_SYNCED' | 'PROVIDER_NAMES_ITS_OWN_VALUES';

const STATUS_BY_CODE: Record<ProviderIdentityMappingErrorCode, number> = {
  SPORT_LEAGUE_NOT_FOUND: 404,
  SPORT_LEAGUE_NOT_SYNCED: 422,
  PROVIDER_NAMES_ITS_OWN_VALUES: 422,
};

class ProviderIdentityMappingError extends Error {
  readonly statusCode: number;

  constructor(message: string, readonly code: ProviderIdentityMappingErrorCode) {
    super(message);
    this.name = 'ProviderIdentityMappingError';
    this.statusCode = STATUS_BY_CODE[code];
  }
}

/** How many rows of each kind the action added: the definitions', and the ids of the league's events, participants, Games and Seasons. */
export type ProviderIdentityMappingCounts = ProviderDefinitionMappingCounts & { readonly events: number; readonly participants: number; readonly games: number; readonly seasons: number };

const NONE_ADDED: ProviderIdentityMappingCounts = { slots: 0, positions: 0, conferences: 0, divisions: 0, seedGroups: 0, events: 0, participants: 0, games: 0, seasons: 0 };

export interface ProviderIdentityMappingServiceDeps {
  mappings: Pick<ProviderDefinitionMappingRepository, 'addMissing'>;
  /** The league's definitions, and the rows of ours a provider reads by an id, each read and written by its own owner in the caller's unit of work. */
  sportLeagues: Pick<SportLeagueSyncReads, 'findMappingDefinitions'>;
  seasons: Pick<SportLeagueSeasonRepository, 'addMissingProviderIds'>;
  sportEvents: Pick<SportEventRepository, 'findIdsNamedByEventsProvider' | 'addMissingProviderIds'>;
  games: Pick<SportEventRoundMatchGameRepository, 'findIdsOfSportLeague' | 'addMissingProviderIds'>;
  participants: Pick<SportLeagueParticipantProviderMappingRepository, 'findWithoutIdAtProviders' | 'addMissingProviderIds'>;
  findings: Pick<ProviderSyncFindingService, 'resolveValuesOfProviders' | 'resolveCompetitionValuesOfProviders'>;
  /** What each finding kind is (#4423): which ones say a value has no mapping row. */
  kindDefinitions: Pick<ProviderSyncFindingKindDefinitionReader, 'allDefinitions'>;
  logger?: FastifyBaseLogger;
}

export class ProviderIdentityMappingService {
  constructor(private readonly deps: ProviderIdentityMappingServiceDeps) {}

  /**
   * Writes the league's missing identity mapping rows at each mapping some sync of the league reads
   * at a provider naming our keys (#3288: a league may read its events from one provider and its
   * scores from another), with each of its events' ids there, and resolves the open unmapped-value
   * findings about the values now mapped, in the caller's unit of work. Answers how many rows of each
   * kind it added, summed over those mappings; a second call answers zeros.
   *
   * 404 SPORT_LEAGUE_NOT_FOUND; 422 SPORT_LEAGUE_NOT_SYNCED for a league that syncs from no
   * provider; 422 PROVIDER_NAMES_ITS_OWN_VALUES for a league none of whose syncs reads a provider
   * naming our keys: their values are their own. A refusal writes nothing.
   */
  async apply(sportLeagueId: string): Promise<ProviderIdentityMappingCounts> {
    const league = await this.deps.sportLeagues.findMappingDefinitions(sportLeagueId);
    if (league === null) throw new ProviderIdentityMappingError(`Sport league ${sportLeagueId} was not found.`, 'SPORT_LEAGUE_NOT_FOUND');
    if (league.syncMappings.length === 0) {
      throw new ProviderIdentityMappingError(`${league.sportLeagueName} syncs from no provider, so there is nothing to map its definitions to.`, 'SPORT_LEAGUE_NOT_SYNCED');
    }
    // Each provider is read with the league, so a provider another task made seconds ago is judged as its row reads.
    const ourKeys = league.syncMappings.filter((mapping) => mapping.provider.namesOurKeys);
    if (ourKeys.length === 0) {
      const names = [...new Set(league.syncMappings.map((mapping) => mapping.provider.name))].join(' and ');
      throw new ProviderIdentityMappingError(
        `${league.sportLeagueName} syncs from ${names}, whose slot, position, conference, division, seed group and event values are its own, so they cannot be written from the league's definitions.`,
        'PROVIDER_NAMES_ITS_OWN_VALUES',
      );
    }
    return this.write(league, ourKeys.map((mapping) => ({ sportLeagueProviderMappingId: mapping.id, providerRowId: mapping.provider.id, providerCode: mapping.provider.code })));
  }

  /**
   * The same rows written at one mapping no sync reads yet (#3288 slice c3): a provider switch's
   * re-map onto a provider naming our keys, which has nothing to match, writes them here so the
   * switch finds every id in place. The caller has judged the provider; a league no longer there
   * answers zeros.
   */
  async applyAt(sportLeagueId: string, target: ProviderDefinitionMappingTarget): Promise<ProviderIdentityMappingCounts> {
    const league = await this.deps.sportLeagues.findMappingDefinitions(sportLeagueId);
    if (league === null) return NONE_ADDED;
    return this.write(league, [target]);
  }

  private async write(league: LeagueMappingDefinitions, targets: readonly ProviderDefinitionMappingTarget[]): Promise<ProviderIdentityMappingCounts> {
    const { sportLeagueId } = league;
    const definitions = await this.deps.mappings.addMissing(sportLeagueId, targets.map((target) => target.sportLeagueProviderMappingId), definitionRowsOf(league));
    const added = { ...definitions, ...(await this.addOwnIds(league, targets)) };
    const resolved = await this.resolveMappedValues([...new Map(targets.map((target) => [target.providerRowId, providerRowOf(target)])).values()], league);
    this.deps.logger?.info(
      { action: 'ingestion.identityMappings.applied', sportLeagueId, sportLeagueProviderMappingIds: targets.map((target) => target.sportLeagueProviderMappingId), added, findingsResolved: resolved },
      'Wrote a league\'s identity mapping rows',
    );
    return added;
  }

  /**
   * Gives each of the league's events, participants, Games and Seasons its own id as the id the
   * provider reads it by, where it holds none there yet, each through its own owner. An event and a
   * participant hold one id per provider, a Game and a Season one per mapping.
   */
  private async addOwnIds({ sportLeagueId, seasonIds }: LeagueMappingDefinitions, targets: readonly ProviderDefinitionMappingTarget[]): Promise<Pick<ProviderIdentityMappingCounts, 'events' | 'participants' | 'games' | 'seasons'>> {
    const eventIds = await this.deps.sportEvents.findIdsNamedByEventsProvider(sportLeagueId);
    // A participant a provider made from its own document keeps the id it holds there.
    const participants = await this.deps.participants.findWithoutIdAtProviders(sportLeagueId, targets.map((target) => target.providerRowId));
    const gameIds = await this.deps.games.findIdsOfSportLeague(sportLeagueId);
    const events = await this.deps.sportEvents.addMissingProviderIds(targets.flatMap(({ sportLeagueProviderMappingId, providerRowId }) =>
      eventIds.map((sportEventId) => ({ sportEventId, providerId: providerRowId, sportLeagueProviderMappingId, externalId: sportEventId }))));
    const participantsAdded = await this.deps.participants.addMissingProviderIds(sportLeagueId, participants.map((row) => ({ ...row, externalId: row.participantId })));
    const games = await this.deps.games.addMissingProviderIds(sportLeagueId, targets.flatMap(({ sportLeagueProviderMappingId }) =>
      gameIds.map((gameId) => ({ sportEventRoundMatchGameId: gameId, sportLeagueProviderMappingId, externalId: gameId }))));
    const seasons = await this.deps.seasons.addMissingProviderIds(sportLeagueId, targets.flatMap(({ sportLeagueProviderMappingId }) =>
      seasonIds.map((sportLeagueSeasonId) => ({ sportLeagueSeasonId, sportLeagueProviderMappingId, providerSeasonId: sportLeagueSeasonId }))));
    return { events, participants: participantsAdded, games, seasons };
  }

  /**
   * Resolves the provider's open unmapped-value findings about the values now mapped. A
   * SEED_GROUP_UNMAPPED finding names its competition (#3398), and resolves only where that
   * competition has a group with that code, which now has its own row.
   */
  private async resolveMappedValues(providers: readonly ProviderRowRef[], league: LeagueMappingDefinitions): Promise<number> {
    const { sportLeagueId } = league;
    const mapped: Record<Exclude<IdentityMappedValueKind, typeof ProviderSyncFindingKind.SEED_GROUP_UNMAPPED>, readonly string[]> = {
      [ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED]: league.slots.map((slot) => slot.key),
      [ProviderSyncFindingKind.CONFERENCE_UNMAPPED]: league.conferences.map((conference) => conference.code),
      [ProviderSyncFindingKind.DIVISION_UNMAPPED]: league.divisions.map((division) => division.code),
      [ProviderSyncFindingKind.POSITION_UNMAPPED]: league.positions.map((position) => position.code),
    };
    let resolved = 0;
    for (const { code: kind } of this.deps.kindDefinitions.allDefinitions().filter(isIdentityMappedValueKind)) {
      if (kind === ProviderSyncFindingKind.SEED_GROUP_UNMAPPED) {
        const competitionValues = league.seedGroups.map((group) => ({ sportLeagueCompetitionId: group.sportLeagueCompetitionId, providerValue: group.code }));
        if (competitionValues.length > 0) resolved += await this.deps.findings.resolveCompetitionValuesOfProviders(providers, { kind, sportLeagueId, competitionValues });
        continue;
      }
      const providerValues = mapped[kind];
      if (providerValues.length > 0) resolved += await this.deps.findings.resolveValuesOfProviders(providers, { kind, sportLeagueId, providerValues });
    }
    return resolved;
  }
}

/** The rows that name each of a league's definitions by its own key or code. */
function definitionRowsOf(league: LeagueMappingDefinitions): ProviderDefinitionMappingRows {
  return {
    slots: league.slots.map((slot) => ({ slotDefinitionId: slot.id, place: { matchType: SlotProviderMatchType.PROVIDER_CODE, code: slot.key } })),
    positions: league.positions.map((position) => ({ positionId: position.id, providerCode: position.code })),
    conferences: league.conferences.map((conference) => ({ conferenceId: conference.id, providerCode: conference.code })),
    divisions: league.divisions.map((division) => ({ conferenceId: division.conferenceId, divisionId: division.id, providerCode: division.code })),
    seedGroups: league.seedGroups.map((group) => ({ sportLeagueCompetitionId: group.sportLeagueCompetitionId, seedGroupId: group.id, providerValue: group.code })),
  };
}
