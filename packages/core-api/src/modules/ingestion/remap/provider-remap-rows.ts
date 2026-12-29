/**
 * What a provider switch reads and writes of a sport league's provider-keyed rows (#2032, slice 28).
 * Its mappings, Seasons and slots are the sport catalog's, its Games and events the events', its
 * teams and players the participants', what a provider calls its definitions and the provider's own
 * settings the provider data's, a kickoff a root admin holds the admin overrides', and the newest
 * re-map the job queue's. This joins them, each read a fixed few however many rows there are.
 */
import type {
  AdminOverrideRepository,
  BackgroundJobRepository,
  LatestRemap,
  ProviderDefinitionMappingRepository,
  ProviderSettingsRepository,
  RemapCatalogRepository,
  RemapConfirmedSlotGame,
  RemapEventRepository,
  RemapGameMappingWrite,
  RemapKickoffOverride,
  RemapMappingRow,
  RemapMissingMapping,
  RemapParticipantReader,
  RemapPlayers,
  RemapProviderMapping,
  RemapSeasonGames,
  RemapUnmappedEvent,
  SportLeagueParticipantProviderMappingRepository,
  SportLeagueRepository,
  SportLeagueSeasonRepository,
} from '@poolmaster/shared/db';
import { mappedProviderLeagueOf, ParticipantType, ProviderSyncFindingReason, RemapProviderJobKickoffsSchema } from '@poolmaster/shared/domain';

export interface ProviderRemapRowsDeps {
  catalog: RemapCatalogRepository;
  sportLeagues: Pick<SportLeagueRepository, 'findCurrentSeason'>;
  seasons: Pick<SportLeagueSeasonRepository, 'findTeamsOfSeason'>;
  events: RemapEventRepository;
  participants: RemapParticipantReader;
  participantMappings: Pick<SportLeagueParticipantProviderMappingRepository, 'addMissingProviderIds'>;
  definitionMappings: Pick<ProviderDefinitionMappingRepository, 'findValuesAt'>;
  providers: Pick<ProviderSettingsRepository, 'findLeaguesToCall'>;
  overrides: Pick<AdminOverrideRepository, 'standingKickoffsOfSeasons'>;
  jobs: Pick<BackgroundJobRepository, 'findLatestRemap'>;
}

/** The rows of `from` whose subject has none at `to`. */
function lacking<T>(fromRows: readonly T[], toRows: readonly T[], subjectOf: (row: T) => string): T[] {
  const covered = new Set(toRows.map(subjectOf));
  return fromRows.filter((row) => !covered.has(subjectOf(row)));
}

export class ProviderRemapRows {
  constructor(private readonly deps: ProviderRemapRowsDeps) {}

  /**
   * A sport league's provider league mapping, with its provider; null when the league has none by that id.
   * Called by: `ProviderRemapService`, for the two mappings a queued re-map names.
   * Don't use for: the mapping to a known provider league (`findMappingOfProviderLeague`).
   */
  async findMapping(sportLeagueId: string, mappingId: string): Promise<RemapProviderMapping | null> {
    return this.withProvider(await this.deps.catalog.findMapping(sportLeagueId, mappingId));
  }

  /**
   * A sport league's mapping to a provider league; null when it has none to that one.
   * Called by: `ProviderRemapService`, starting a root admin's re-map.
   * Don't use for: a mapping known by its id (`findMapping`).
   */
  async findMappingOfProviderLeague(sportLeagueId: string, providerLeagueId: string): Promise<RemapProviderMapping | null> {
    return this.withProvider(await this.deps.catalog.findMappingOfProviderLeague(sportLeagueId, providerLeagueId));
  }

  private async withProvider(row: RemapMappingRow | null): Promise<RemapProviderMapping | null> {
    if (row === null) return null;
    const { providerLeagueId, ...mapping } = row;
    const providerLeague = (await this.deps.providers.findLeaguesToCall([providerLeagueId])).get(providerLeagueId);
    // The mapping's foreign key says there is one.
    if (providerLeague === undefined) throw new Error(`No provider league ${providerLeagueId}, which mapping ${mapping.id} names`);
    return { ...mapping, ...mappedProviderLeagueOf(providerLeague), providerLeague };
  }

  /**
   * The league's newest re-map onto its mapping to the provider league (#2032): its status, which a
   * switch waits on, and once it SUCCEEDED what it found of each standing kickoff override (#3288),
   * read back from its answer; null when none was queued, or the league is not mapped to it.
   * Called by: `SportLeagueService`, for a provider change's preview and refusal.
   * Don't use for: starting a re-map (`ProviderRemapService.remapJob`).
   */
  async findLatestRemap(sportLeagueId: string, providerLeagueId: string): Promise<LatestRemap | null> {
    const mappingId = await this.deps.catalog.findMappingId(sportLeagueId, providerLeagueId);
    const job = mappingId === null ? null : await this.deps.jobs.findLatestRemap(sportLeagueId, mappingId);
    if (job === null) return null;
    // The answer is read through its codec: a re-map from before #3288 compared no kickoff, so it has none.
    const answer = RemapProviderJobKickoffsSchema.safeParse(job.result);
    return { status: job.status, kickoffOverrides: answer.success ? answer.data.kickoffOverrides : [] };
  }

  /**
   * The ids of the league's Seasons, in id order: what a re-map asks its reads about, a part per
   * Season it finds something in (#3005).
   * Called by: `ProviderRemapService`.
   * Don't use for: the Seasons a sync reads (`SportLeagueSeasonRepository.findForSync`).
   */
  findSeasonIds(sportLeagueId: string): Promise<string[]> {
    return this.deps.catalog.findSeasonIds(sportLeagueId);
  }

  /**
   * The standing kickoff overrides on Games of the league's Seasons named, each with the kickoff
   * it holds, the Game's id at `to` and its Season's id there (#3288): what a re-map compares with
   * the new feed. Oldest first.
   * Called by: `ProviderRemapService`, planning and writing a Season's part.
   * Don't use for: every override a provider change reaches (`AdminOverrideRepository.standingOverridesOfLeague`).
   */
  async findKickoffOverridesAt(to: RemapProviderMapping, sportLeagueSeasonIds: readonly string[]): Promise<RemapKickoffOverride[]> {
    const overrides = await this.deps.overrides.standingKickoffsOfSeasons(to.sportLeagueId, sportLeagueSeasonIds);
    if (overrides.length === 0) return [];
    const games = await this.deps.events.findKickoffGames(overrides.map((override) => override.gameId), to.id);
    const seasonIdsThere = await this.deps.catalog.findProviderSeasonIds(to.id, [...new Set([...games.values()].map((game) => game.sportLeagueSeasonId))]);
    return overrides.flatMap(({ id: adminOverrideId, gameId }) => {
      const game = games.get(gameId);
      return game === undefined ? [] : [{ adminOverrideId, ...game, providerSeasonIdAtTarget: seasonIdsThere.get(game.sportLeagueSeasonId) ?? null }];
    });
  }

  /**
   * Each data value the `from` mapping has and the `to` mapping lacks: position, conference and
   * division codes, Season ids, slot and seed group values, scored formats, session types, and
   * the teams `from`'s provider has an id for and `to`'s does not.
   * Called by: `ProviderRemapService`, for the re-map's `mappings` part.
   * Don't use for: the Games, events or players still to re-map (their own reads below).
   */
  async findMissingDataMappings(from: RemapProviderMapping, to: RemapProviderMapping): Promise<RemapMissingMapping[]> {
    const mappingIds = [from.id, to.id] as const;
    const [definitions, catalog, teams] = await Promise.all([
      this.deps.definitionMappings.findValuesAt(from.sportLeagueId, mappingIds),
      this.deps.catalog.findValuesAt(from.sportLeagueId, mappingIds),
      this.deps.participants.findTeamIdsAt(from.sportLeagueId, [from.providerRowId, to.providerRowId]),
    ]);
    const split = <T extends { sportLeagueProviderMappingId: string }>(rows: readonly T[]): [T[], T[]] => [rows.filter((row) => row.sportLeagueProviderMappingId === from.id), rows.filter((row) => row.sportLeagueProviderMappingId === to.id)];
    const missing: RemapMissingMapping[] = [];
    const add = (providerValue: string, reason: ProviderSyncFindingReason, participantId: string | null = null) => missing.push({ providerValue, providerSeasonPlace: null, reason, participantId });
    for (const row of lacking(...split(definitions.positions), (each) => each.definitionId)) add(row.providerValue, ProviderSyncFindingReason.POSITION_NOT_AT_TARGET);
    for (const row of lacking(...split(definitions.conferences), (each) => each.definitionId)) add(row.providerValue, ProviderSyncFindingReason.CONFERENCE_NOT_AT_TARGET);
    for (const row of lacking(...split(definitions.divisions), (each) => each.definitionId)) add(row.providerValue, ProviderSyncFindingReason.DIVISION_NOT_AT_TARGET);
    for (const row of lacking(...split(catalog.seasons), (each) => each.sportLeagueSeasonId)) add(row.providerSeasonId, ProviderSyncFindingReason.SEASON_NOT_AT_TARGET);
    for (const { providerValue, providerSeasonPlace } of lacking(...split(definitions.slots), (each) => each.definitionId)) {
      missing.push({ providerValue, providerSeasonPlace, reason: ProviderSyncFindingReason.SLOT_NOT_AT_TARGET, participantId: null });
    }
    for (const row of lacking(...split(definitions.seedGroups), (each) => each.definitionId)) add(row.providerValue, ProviderSyncFindingReason.SEED_GROUP_NOT_AT_TARGET);
    for (const row of lacking(...split(catalog.formats), (each) => each.format)) add(row.format, ProviderSyncFindingReason.SCORED_FORMAT_NOT_AT_TARGET);
    const [fromSessions, toSessions] = split(catalog.sessionTypes);
    if (fromSessions.length > 0 && toSessions.length === 0) for (const row of fromSessions) add(row.providerSessionType, ProviderSyncFindingReason.SESSION_TYPE_NOT_AT_TARGET);
    const teamsAt = (providerId: string) => teams.filter((row) => row.providerId === providerId);
    for (const row of lacking(teamsAt(from.providerRowId), teamsAt(to.providerRowId), (each) => each.participantId)) add(row.externalId, ProviderSyncFindingReason.TEAM_NOT_AT_TARGET, row.participantId);
    return missing;
  }

  /**
   * The Games of the league's Seasons named that `from`'s provider has an id for and `to`'s does
   * not, by Season: a Game a later one replaced is left out, and so is a Season with none.
   * Called by: `ProviderRemapService`, planning and writing a Season's part.
   * Don't use for: the events themselves (`findEventsUnmappedAt`).
   */
  async findGamesToRemap(from: RemapProviderMapping, to: RemapProviderMapping, sportLeagueSeasonIds: readonly string[]): Promise<RemapSeasonGames[]> {
    const games = await this.deps.events.findGamesToRemap(from, to, sportLeagueSeasonIds);
    if (games.length === 0) return [];
    const [seasonIdsThere, teams] = await Promise.all([
      this.deps.catalog.findProviderSeasonIds(to.id, [...new Set(games.map((game) => game.sportLeagueSeasonId))]),
      this.deps.participants.findTeamIdsAt(to.sportLeagueId, [to.providerRowId]),
    ]);
    const teamIdThere = new Map(teams.map((team) => [team.participantId, team.externalId]));
    const bySeason = new Map<string, RemapSeasonGames>();
    for (const game of games) {
      const teamIds = game.sideParticipantIds.map((participantId) => (participantId === null ? null : teamIdThere.get(participantId) ?? null));
      const [first, second] = teamIds;
      const season = bySeason.get(game.sportLeagueSeasonId) ?? { sportLeagueSeasonId: game.sportLeagueSeasonId, providerSeasonIdAtTarget: seasonIdsThere.get(game.sportLeagueSeasonId) ?? null, games: [] };
      season.games.push({
        sportEventRoundMatchGameId: game.id,
        sportEventId: game.sportEventId,
        currentExternalId: game.currentExternalId,
        scheduledDate: game.scheduledDate,
        teamExternalIds: teamIds.length === 2 && typeof first === 'string' && typeof second === 'string' ? [first, second] : null,
        eventExternalIdAtTarget: game.eventExternalIdAtTarget,
      });
      bySeason.set(game.sportLeagueSeasonId, season);
    }
    return [...bySeason.values()].sort((left, right) => left.sportLeagueSeasonId.localeCompare(right.sportLeagueSeasonId));
  }

  /**
   * The events of the league's Seasons named that `from`'s provider has an id for and `to`'s does not.
   * Called by: `ProviderRemapService`, planning and writing a Season's part.
   * Don't use for: their Games (`findGamesToRemap`).
   */
  findEventsUnmappedAt(from: RemapProviderMapping, to: RemapProviderMapping, sportLeagueSeasonIds: readonly string[]): Promise<RemapUnmappedEvent[]> {
    return this.deps.events.findEventsUnmappedAt(from, to, sportLeagueSeasonIds);
  }

  /**
   * The league's players `from`'s provider has an id for and `to`'s does not, each with his
   * current Season team's id at `to` and whether an open or live contest counts him.
   * Called by: `ProviderRemapService`, planning and writing the roster's part.
   * Don't use for: a roster sync's players (`SportLeagueRosterRepository.findRosterIds`).
   */
  async findPlayersToRemap(from: RemapProviderMapping, to: RemapProviderMapping): Promise<RemapPlayers> {
    const { sportLeagueId } = from;
    const sportLeagueSeasonId = (await this.deps.sportLeagues.findCurrentSeason(sportLeagueId))?.currentSeasonId ?? null;
    const [players, externalIdsMappedAtTarget, providerSeasonIds, seasonTeams, teams] = await Promise.all([
      this.deps.participants.findPlayersNotAt({ sportLeagueId, sportLeagueSeasonId }, from.providerRowId, to.providerRowId),
      this.deps.participants.findPlayerExternalIds(sportLeagueId, to.providerRowId),
      sportLeagueSeasonId === null ? new Map<string, string>() : this.deps.catalog.findProviderSeasonIds(to.id, [sportLeagueSeasonId]),
      sportLeagueSeasonId === null ? new Map<string, string>() : this.deps.seasons.findTeamsOfSeason(sportLeagueSeasonId),
      this.deps.participants.findTeamIdsAt(sportLeagueId, [to.providerRowId]),
    ]);
    const inOpenContests = await this.deps.events.findPlayersInOpenContests(sportLeagueId, players.map((player) => player.participantId));
    const teamIdThere = new Map(teams.map((team) => [team.participantId, team.externalId]));
    return {
      providerSeasonIdAtTarget: sportLeagueSeasonId === null ? null : providerSeasonIds.get(sportLeagueSeasonId) ?? null,
      players: players.map(({ seasonTeamId, ...player }) => {
        const team = seasonTeamId === null ? undefined : seasonTeams.get(seasonTeamId);
        return { ...player, teamExternalIdAtTarget: team === undefined ? null : teamIdThere.get(team) ?? null, inOpenContest: inOpenContests.has(player.participantId) };
      }),
      externalIdsMappedAtTarget,
    };
  }

  /**
   * Writes the players' ids at `to` in one statement; a row already there is kept.
   * Called by: `ProviderRemapService`, under the players' locks.
   * Don't use for: a feed's new players (`SportLeagueRosterRepository.applyRoster`).
   */
  async writePlayerMappings(to: RemapProviderMapping, players: ReadonlyArray<{ participantId: string; externalId: string }>): Promise<void> {
    await this.deps.participantMappings.addMissingProviderIds(to.sportLeagueId, players.map(({ participantId, externalId }) => ({ participantId, externalId, providerId: to.providerRowId, participantType: ParticipantType.INDIVIDUAL })));
  }

  /**
   * The games root admins confirmed on the slots of the league's Seasons named for `from` that `to`
   * has no confirmed row for yet. Read after the Games are re-mapped. Within one provider a game
   * keeps its id.
   * Called by: `ProviderRemapService`, planning and writing a Season's part.
   * Don't use for: the games confirmed on one slot (`SportLeagueSeasonRepository`).
   */
  async findConfirmedSlotGamesToRemap(from: RemapProviderMapping, to: RemapProviderMapping, sportLeagueSeasonIds: readonly string[]): Promise<RemapConfirmedSlotGame[]> {
    const confirmed = await this.deps.catalog.findConfirmedGames(from.sportLeagueId, from.id, sportLeagueSeasonIds);
    if (confirmed.length === 0) return [];
    const currentIds = confirmed.map((game) => game.currentExternalId);
    const idThere = from.providerRowId === to.providerRowId ? new Map(currentIds.map((id) => [id, id])) : await this.deps.events.findIdsAtTarget(from.id, to.id, currentIds);
    const alreadyThere = await this.deps.catalog.findConfirmedIds(to.sportLeagueId, to.id, [...idThere.values()]);
    return confirmed
      .map((game) => ({ ...game, externalIdAtTarget: idThere.get(game.currentExternalId) ?? null }))
      .filter((game) => game.externalIdAtTarget === null || !alreadyThere.has(game.externalIdAtTarget));
  }

  /**
   * Confirms the games on their slots for `to`, as the system, in one statement; a row already there is kept.
   * Called by: `ProviderRemapService`, writing a Season's part.
   * Don't use for: a game a root admin confirms (`SlotGameConfirmationService`).
   */
  async writeConfirmedSlotGames(to: RemapProviderMapping, games: ReadonlyArray<{ seasonSlotId: string; externalId: string }>): Promise<void> {
    await this.deps.catalog.confirmGames({ sportLeagueId: to.sportLeagueId, mappingId: to.id }, games);
  }

  /**
   * Writes the Games' and events' ids at `to`, in one transaction; a row already there is kept.
   * Called by: `ProviderRemapService`, under the events' locks.
   * Don't use for: a feed's placement of its games (`SportEventRoundMatchRepository`).
   */
  async writeGameMappings(to: RemapProviderMapping, write: RemapGameMappingWrite): Promise<void> {
    await this.deps.events.writeGameMappings(to, write);
  }
}
