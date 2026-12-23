import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../../core/clock';
import type { ProviderDefinitionMappingCounts, ProviderRemapRepository, ScopeLocks, RemapGameMappingWrite, RemapPlayer, RemapProviderMapping } from '@poolmaster/shared/db';
import { AdminOverrideFact, AdminOverrideLockScope, providerRowOf, syncMappingsOf, syncProviderOf, ProviderSyncKind, type RemapKickoffAgreement, ProviderSyncFindingKind, ProviderSyncFindingReason, ProviderSyncFindingSeverity, type BackgroundJobRequest, type ProviderSyncFindingRaise, type SportLeague, type SportLeagueProviderMapping, soleItem } from '@poolmaster/shared/domain';
import type { ApiErrorCode } from '@poolmaster/contract';
import type { JobRequests } from '../../background-jobs/background-job-queue';
import type { ProviderSeasonScheduleReader } from '../../events/provider-season-schedule-reader';
import type { ProviderRosterPlayer, ProviderSeasonGame } from '../core/provider-interface';
import type { ProviderSyncFindingService } from '../findings/provider-sync-finding-service';
import type { ProviderIdentityMappingService } from '../provider-identity-mapping-service';
import type { SportLeagueService } from '../../sport-catalog/sport-league-service';
import { remapProviderJob, type RemapProviderJobPayload } from './provider-remap-job-requests';
import { matchRemapGames, type RemapGameUnmatched } from './remap-game-match';
import { isRemapTarget } from './remap-target';
import { ADMIN_OVERRIDE_FACT_POLICIES } from '../../admin-overrides/fact-policies';
import { ServerBusyError } from '../../../core/unit-of-work';

export interface ProviderRemapServiceDeps {
  /** The switch, not the re-map, reads the newest re-map's status. */
  remap: Omit<ProviderRemapRepository, 'findLatestRemap'>;
  sportLeagues: { findById(id: string): Promise<SportLeague | null> };
  schedule: Pick<ProviderSeasonScheduleReader, 'listSeasonGamesAt' | 'listSeasonRosterAt'>;
  findings: Pick<ProviderSyncFindingService, 'raise' | 'resolveOfLeagueOfProviderNotSeenSince'>;
  /** Maps the league to the provider league a re-map targets when it is not yet, refused as the switch is (#3288). */
  providerLeagues: Pick<SportLeagueService, 'mapForRemap'>;
  /** Writes the identity rows at a provider naming our keys, which a re-map onto one does instead of matching (#3288 slice c3). */
  identity: Pick<ProviderIdentityMappingService, 'applyAt'>;
  /**
   * The events' and players' locks, taken by the write before it reads what it decides on: an
   * event's Games and its kickoff overrides are written under the event's, a player's rows under his.
   */
  scopeLocks: Pick<ScopeLocks, 'lockEach'>;
  /** Builds a root admin's re-map, which its route starts (#3152). */
  jobs: JobRequests;
  logger?: FastifyBaseLogger;
  now: Clock;
}

class ProviderRemapError extends Error {
  constructor(message: string, readonly code: ApiErrorCode, readonly statusCode: number) {
    super(message);
    this.name = 'ProviderRemapError';
  }
}

/**
 * What one re-map run found. `kickoffOverrides` is read back by a provider change's preview through
 * `RemapProviderJobKickoffsSchema` (#3288); the counts are its report on Activity.
 */
interface ProviderRemapResult {
  changedCount: number;
  result: {
    missingMappings: number;
    gamesMapped: number;
    gamesUnmatched: number;
    eventsUnmapped: number;
    slotGamesConfirmed: number;
    slotGamesUnmatched: number;
    playersMapped: number;
    playersUnmatched: number;
    kickoffOverrides: RemapKickoffAgreement[];
    /** The identity rows a re-map onto a provider naming our keys wrote, by kind; null for one that matched by feed. */
    identityMappingsAdded: ProviderDefinitionMappingCounts | null;
  };
}

const NOTHING: ProviderRemapResult = { changedCount: 0, result: { missingMappings: 0, gamesMapped: 0, gamesUnmatched: 0, eventsUnmapped: 0, slotGamesConfirmed: 0, slotGamesUnmatched: 0, playersMapped: 0, playersUnmatched: 0, kickoffOverrides: [], identityMappingsAdded: null } };

/**
 * What a re-map's fetch read at the new provider (#3005): each Season's games there by its id
 * there, and its roster for the current Season, with the ids of the events and players it saw,
 * whose locks the write takes before it reads them again.
 */
interface RemapFetched {
  seasonGames: ReadonlyMap<string, ProviderSeasonGame[]>;
  roster: { providerSeasonId: string; players: ProviderRosterPlayer[] } | null;
  sportEventIds: readonly string[];
  participantIds: readonly string[];
}

/** A fetch that read nothing: there was no other mapping, or the new provider names our keys. */
const NOTHING_FETCHED: RemapFetched = { seasonGames: new Map(), roster: null, sportEventIds: [], participantIds: [] };

/** The league changed between the fetch and the write: the write writes nothing, and the retry fetches again. */
function changedSinceFetch(payload: RemapProviderJobPayload, what: string): ServerBusyError {
  return new ServerBusyError(new Error(`Sport league ${payload.sportLeagueId}'s ${what} changed between the re-map's fetch and its write.`));
}

/** Why a Game found no single game at the new provider (#2677), as a typed reason and its count. */
function unmatchedReason(unmatched: RemapGameUnmatched): { reason: ProviderSyncFindingReason; reasonCount: number | null } {
  if (unmatched.game.teamExternalIds === null) return { reason: ProviderSyncFindingReason.GAME_TEAM_ID_MISSING, reasonCount: null };
  if (unmatched.game.scheduledDate === null) return { reason: ProviderSyncFindingReason.GAME_DATE_MISSING, reasonCount: null };
  if (unmatched.shared) return { reason: ProviderSyncFindingReason.GAME_SHARED, reasonCount: null };
  if (unmatched.candidates === 0) return { reason: ProviderSyncFindingReason.GAME_NONE_ON_DAY, reasonCount: null };
  return { reason: ProviderSyncFindingReason.GAME_AMBIGUOUS_ON_DAY, reasonCount: unmatched.candidates };
}

/**
 * The REMAP_PROVIDER job (#2032, slice 28): before a sport league switches its sync to another
 * provider league it is mapped to, checks the data that migration supplies and re-maps what the
 * feed and root admins gave the current one. Everything it cannot match is an ERROR finding, so
 * the switch waits on it; nothing is ever matched by name. Each run raises everything it still
 * finds, and what it no longer finds resolves.
 */
export class ProviderRemapService {
  constructor(private readonly deps: ProviderRemapServiceDeps) {}

  /**
   * A root admin's Run re-mapping (#2032): the re-map of some of the league's syncs onto another
   * provider league, checked, for its route to start (#3152). The syncs are those asked, or every
   * sync the league runs, and they must all read one provider league now (#3288). The league is
   * mapped to the provider league first when it is not yet (#3288). 404 SPORT_LEAGUE_NOT_FOUND;
   * 422 PROVIDER_REMAP_KINDS_DIFFER for syncs that read different provider leagues now; 422
   * PROVIDER_REMAP_NOT_A_SWITCH when one of them syncs from none, or they all sync from that one;
   * then as choosing that provider league for a sync is refused: 404 PROVIDER_LEAGUE_NOT_FOUND,
   * 422 PROVIDER_SPORT_MISMATCH, 422 PROVIDER_NOT_FOUND. A refusal maps nothing.
   */
  async remapJob(input: { sportLeagueId: string; syncProviderLeagueId: string; syncKinds?: readonly ProviderSyncKind[] }): Promise<BackgroundJobRequest> {
    const league = await this.deps.sportLeagues.findById(input.sportLeagueId);
    if (league === null) throw new ProviderRemapError(`Sport league ${input.sportLeagueId} was not found.`, 'SPORT_LEAGUE_NOT_FOUND', 404);
    const syncKinds = Object.values(ProviderSyncKind).filter((kind) => (input.syncKinds === undefined ? syncProviderOf(league, kind) !== null : input.syncKinds.includes(kind)));
    const current = this.currentMappingOf(league, syncKinds);
    if (current === 'DIFFER') {
      throw new ProviderRemapError(`${league.name}'s ${syncKinds.join(', ')} read different provider leagues now: re-map them one provider league at a time.`, 'PROVIDER_REMAP_KINDS_DIFFER', 422);
    }
    if (current === null || syncKinds.length === 0 || !isRemapTarget({ currentProviderLeagueId: current.providerLeagueId, providerLeagueId: input.syncProviderLeagueId })) {
      throw new ProviderRemapError(`${league.name} does not sync ${syncKinds.join(', ')} from another provider league than ${input.syncProviderLeagueId}, so there is nothing to re-map.`, 'PROVIDER_REMAP_NOT_A_SWITCH', 422);
    }
    // The re-map is the first step of preparing a provider league for the league: it maps the league
    // to it when it is not yet, refused as choosing it for a sync is (#3288). It selects no sync.
    await this.deps.providerLeagues.mapForRemap(league, input.syncProviderLeagueId);
    const to = await this.deps.remap.findMappingOfProviderLeague(league.id, input.syncProviderLeagueId);
    if (to === null) throw new ProviderRemapError(`${league.name} is not mapped to provider league ${input.syncProviderLeagueId}.`, 'PROVIDER_LEAGUE_NOT_FOUND', 404);
    // Its start is the request's: ADMIN, with the root admin who asked.
    return remapProviderJob(this.deps.jobs, { sportLeagueId: league.id, sportLeagueProviderMappingId: to.id, fromSportLeagueProviderMappingId: current.id }, {});
  }

  /**
   * The one mapping `syncKinds` all read now (#3288); null when one of them reads none, and DIFFER
   * when they read different mappings.
   */
  private currentMappingOf(league: SportLeague, syncKinds: readonly ProviderSyncKind[]): SportLeagueProviderMapping | null | 'DIFFER' {
    const mappings = syncKinds.map((kind) => syncProviderOf(league, kind));
    if (mappings.some((mapping) => mapping === null)) return null;
    const ids = new Set(mappings.map((mapping) => mapping?.id));
    return ids.size > 1 ? 'DIFFER' : mappings[0] ?? null;
  }

  /**
   * @jobRunner REMAP_PROVIDER
   *
   * The re-map's fetch (#3005): reads, with no unit of work open, the new provider's games of each
   * Season the re-map matches against or compares a kickoff in, and its roster for the current
   * Season, and answers the write. It reads our rows only to know what to ask, and hands the write
   * the provider's answers and the ids of the rows it saw, whose locks the write takes.
   */
  async fetch(payload: RemapProviderJobPayload): Promise<() => Promise<ProviderRemapResult>> {
    const pair = await this.mappingsOf(payload);
    if (pair === null || pair.to.providerLeague.provider.namesOurKeys) return () => this.write(payload, NOTHING_FETCHED);
    const { from, to } = pair;
    const sameProvider = from.providerRowId === to.providerRowId;
    const [seasons, overrides, unmapped, players] = await Promise.all([
      this.deps.remap.findGamesToRemap(from, to),
      this.deps.remap.findKickoffOverridesAt(to),
      sameProvider ? Promise.resolve([]) : this.deps.remap.findEventsUnmappedAt(from, to),
      sameProvider ? Promise.resolve(null) : this.deps.remap.findPlayersToRemap(from, to),
    ]);
    const providerSeasonIds = new Set([
      // Within one provider the Games' ids are copied, not matched (#2678), so no Season of theirs is read for them.
      ...(sameProvider ? [] : seasons.flatMap((season) => (season.providerSeasonIdAtTarget === null ? [] : [season.providerSeasonIdAtTarget]))),
      // Every override's Season, matched or not: the write may match its Game before it compares it.
      ...overrides.flatMap((override) => (override.providerSeasonIdAtTarget === null ? [] : [override.providerSeasonIdAtTarget])),
    ]);
    const seasonGames = new Map<string, ProviderSeasonGame[]>();
    for (const providerSeasonId of providerSeasonIds) seasonGames.set(providerSeasonId, await this.deps.schedule.listSeasonGamesAt(to.sportLeague, to, providerSeasonId));
    const rosterSeasonId = players?.providerSeasonIdAtTarget ?? null;
    const roster = rosterSeasonId === null ? null : { providerSeasonId: rosterSeasonId, players: await this.deps.schedule.listSeasonRosterAt(to.sportLeague, to, rosterSeasonId) };
    const fetched: RemapFetched = {
      seasonGames,
      roster,
      sportEventIds: [...new Set([
        ...seasons.flatMap((season) => season.games.map((game) => game.sportEventId)),
        ...overrides.map((override) => override.sportEventId),
        ...unmapped.map((event) => event.sportEventId),
      ])],
      participantIds: players?.players.map((player) => player.participantId) ?? [],
    };
    return () => this.write(payload, fetched);
  }

  /** The mapping re-mapped from and the one onto, or null when there is no other mapping to re-map onto. */
  private async mappingsOf(payload: RemapProviderJobPayload): Promise<{ from: RemapProviderMapping; to: RemapProviderMapping } | null> {
    const league = await this.deps.sportLeagues.findById(payload.sportLeagueId);
    // The mapping re-mapped from, while some sync still reads it: they may have switched since it was queued.
    const stillRead = league !== null && syncMappingsOf(league).some((mapping) => mapping.id === payload.fromSportLeagueProviderMappingId);
    const fromId = stillRead ? payload.fromSportLeagueProviderMappingId : null;
    const to = await this.deps.remap.findMapping(payload.sportLeagueId, payload.sportLeagueProviderMappingId);
    const from = fromId === null ? null : await this.deps.remap.findMapping(payload.sportLeagueId, fromId);
    return from === null || to === null || from.id === to.id ? null : { from, to };
  }

  /**
   * The re-map's write, in the job's unit of work (#3005): takes the locks of the events and the
   * players the fetch saw, in the one lock order (sport event, then participant), then reads again
   * every row it decides on and writes the mappings and findings. A row the fetch did not see (an
   * event or a player new since), or a Season whose games it did not read, means the league changed
   * between the two steps: the write throws, writes nothing, and the retry fetches again.
   */
  private async write(payload: RemapProviderJobPayload, fetched: RemapFetched): Promise<ProviderRemapResult> {
    const runStartedAt = this.deps.now();
    if (fetched.sportEventIds.length > 0) await this.deps.scopeLocks.lockEach(AdminOverrideLockScope.SPORT_EVENT, fetched.sportEventIds);
    if (fetched.participantIds.length > 0) await this.deps.scopeLocks.lockEach(AdminOverrideLockScope.PARTICIPANT, fetched.participantIds);
    const pair = await this.mappingsOf(payload);
    if (pair === null) {
      this.deps.logger?.info({ action: 'ingestion.remap.nothingToRemap', ...payload }, 'A provider re-map found no other mapping to re-map onto');
      return NOTHING;
    }
    const { from, to } = pair;
    if (to.providerLeague.provider.namesOurKeys) return this.writeIdentity(from, to, runStartedAt);
    if (fetched === NOTHING_FETCHED) throw changedSinceFetch(payload, 'its mappings');
    const lockedEvents = new Set(fetched.sportEventIds);
    const lockedPlayers = new Set(fetched.participantIds);
    const seenEvent = (sportEventId: string) => {
      if (!lockedEvents.has(sportEventId)) throw changedSinceFetch(payload, `event ${sportEventId}`);
    };
    const seasonGamesAt = (providerSeasonId: string) => {
      const games = fetched.seasonGames.get(providerSeasonId);
      if (games === undefined) throw changedSinceFetch(payload, `provider Season ${providerSeasonId}`);
      return Promise.resolve(games);
    };
    const rosterAt = (providerSeasonId: string) => {
      if (fetched.roster?.providerSeasonId !== providerSeasonId) throw changedSinceFetch(payload, `the roster of provider Season ${providerSeasonId}`);
      return fetched.roster.players;
    };
    const raises: ProviderSyncFindingRaise[] = [];
    // The values are the current feed's and the rows ours: no feed sent a name for them, and why
    // each was raised is its typed reason (#2677), never a sentence.
    const raise = (
      kind: ProviderSyncFindingKind,
      subject: Pick<ProviderSyncFindingRaise, 'sportEventId' | 'providerValue' | 'providerSeasonPlace' | 'participantId' | 'seasonSlotId'>,
      why: { reason: ProviderSyncFindingReason; reasonCount?: number | null },
    ) => raises.push({
      kind,
      severity: ProviderSyncFindingSeverity.ERROR,
      sportLeagueId: payload.sportLeagueId,
      providerId: from.providerRowId,
      providerValueName: null,
      reason: why.reason,
      reasonCount: why.reasonCount ?? null,
      ...subject,
    });

    const missing = await this.deps.remap.findMissingDataMappings(from, to);
    for (const value of missing) {
      raise(ProviderSyncFindingKind.REMAP_MAPPING_MISSING, { sportEventId: null, providerValue: value.providerValue, providerSeasonPlace: value.providerSeasonPlace, participantId: value.participantId }, { reason: value.reason });
    }

    // Two provider leagues of one provider send the same ids, but a game id is one league mapping's
    // (#2678): a switch within one provider copies each Game's id to the new mapping as it is.
    const sameProvider = from.providerRowId === to.providerRowId;
    const games = sameProvider ? await this.copyGames(from, to, seenEvent) : await this.remapGames(from, to, seasonGamesAt, seenEvent);
    for (const unmatched of games.unmatched) {
      raise(ProviderSyncFindingKind.REMAP_GAME_UNMATCHED, { sportEventId: unmatched.game.sportEventId, providerValue: unmatched.game.currentExternalId, providerSeasonPlace: null, participantId: null }, unmatchedReason(unmatched));
    }
    // M3: a game a root admin confirmed on a slot is confirmed for the new mapping as the same game.
    const confirmed = await this.deps.remap.findConfirmedSlotGamesToRemap(from, to);
    const reconfirmed = confirmed.flatMap((game) => (game.externalIdAtTarget === null ? [] : [{ seasonSlotId: game.seasonSlotId, externalId: game.externalIdAtTarget }]));
    if (reconfirmed.length > 0) await this.deps.remap.writeConfirmedSlotGames(to, reconfirmed);
    for (const game of confirmed.filter((each) => each.externalIdAtTarget === null)) {
      raise(ProviderSyncFindingKind.REMAP_GAME_UNMATCHED, { sportEventId: null, providerValue: game.currentExternalId, providerSeasonPlace: null, participantId: null, seasonSlotId: game.seasonSlotId }, { reason: ProviderSyncFindingReason.SLOT_GAME_NOT_MATCHED });
    }
    const unmappedEvents = sameProvider ? [] : await this.deps.remap.findEventsUnmappedAt(from, to);
    for (const event of unmappedEvents) seenEvent(event.sportEventId);
    for (const event of unmappedEvents) {
      raise(ProviderSyncFindingKind.REMAP_MAPPING_MISSING, { sportEventId: event.sportEventId, providerValue: event.currentExternalId, providerSeasonPlace: null, participantId: null }, { reason: ProviderSyncFindingReason.EVENT_NOT_AT_TARGET });
    }
    // Player mappings are keyed by provider too, so a switch within one provider keeps them all.
    const players = sameProvider ? { mapped: 0, oursUnmatched: [], theirsUnmatched: [] } : await this.remapPlayers(from, to, rosterAt, (participantId) => {
      if (!lockedPlayers.has(participantId)) throw changedSinceFetch(payload, `player ${participantId}`);
    });
    // Only a player an open or live contest counts holds the switch up (B): without a cross-reference
    // id every player is unmatched, and an ERROR each would make the switch impossible.
    for (const player of players.oursUnmatched.filter((each) => each.inOpenContest)) {
      raise(ProviderSyncFindingKind.REMAP_MAPPING_MISSING, { sportEventId: null, providerValue: player.currentExternalId, providerSeasonPlace: null, participantId: player.participantId }, { reason: ProviderSyncFindingReason.PLAYER_NOT_AT_TARGET });
    }
    for (const player of players.theirsUnmatched) {
      raises.push({
        kind: ProviderSyncFindingKind.REMAP_PLAYER_UNMATCHED,
        severity: ProviderSyncFindingSeverity.WARNING,
        sportLeagueId: payload.sportLeagueId,
        sportEventId: null,
        providerId: to.providerRowId,
        providerValue: player.externalId,
        // The new feed's own name for its player (#2677).
        providerValueName: player.name,
      });
    }

    const kickoffOverrides = await this.compareKickoffs(to, seasonGamesAt, seenEvent);

    await this.deps.findings.raise(raises);
    await this.resolveNotSeen(from, to, runStartedAt);
    const result = {
      missingMappings: missing.length,
      gamesMapped: games.mapped,
      gamesUnmatched: games.unmatched.length,
      eventsUnmapped: unmappedEvents.length,
      slotGamesConfirmed: reconfirmed.length,
      slotGamesUnmatched: confirmed.length - reconfirmed.length,
      playersMapped: players.mapped,
      playersUnmatched: players.theirsUnmatched.length,
      kickoffOverrides,
      identityMappingsAdded: null,
    };
    this.deps.logger?.info({ action: 'ingestion.remap.checked', ...payload, ...result, kickoffOverrides: kickoffOverrides.length }, 'Re-mapped a sport league onto another provider league');
    return { changedCount: games.mapped + reconfirmed.length + players.mapped, result };
  }

  /**
   * A re-map onto a provider naming our keys (#3288 slice c3): there is nothing to translate, since
   * the new provider's id for each Season, event, participant and Game is its own, so it matches
   * nothing and reads no feed or document. It writes those ids, and the definitions' keys, through
   * the identity action's own function, raises nothing, and resolves what an earlier run raised.
   */
  private async writeIdentity(from: RemapProviderMapping, to: RemapProviderMapping, runStartedAt: Date): Promise<ProviderRemapResult> {
    const added = await this.deps.identity.applyAt(to.sportLeagueId, { sportLeagueProviderMappingId: to.id, providerRowId: to.providerRowId, providerCode: to.providerCode });
    await this.resolveNotSeen(from, to, runStartedAt);
    const result = { ...NOTHING.result, identityMappingsAdded: added };
    this.deps.logger?.info({ action: 'ingestion.remap.identityWritten', sportLeagueId: to.sportLeagueId, sportLeagueProviderMappingId: to.id, fromSportLeagueProviderMappingId: from.id, added }, 'Re-mapped a sport league onto a provider naming our keys');
    return { changedCount: Object.values(added).reduce((sum, count) => sum + count, 0), result };
  }

  /** Each re-map finding of the league an earlier run raised and this one did not. */
  private async resolveNotSeen(from: RemapProviderMapping, to: RemapProviderMapping, runStartedAt: Date): Promise<void> {
    const resolveSubjects = [
      { kind: ProviderSyncFindingKind.REMAP_MAPPING_MISSING, provider: providerRowOf(from) },
      { kind: ProviderSyncFindingKind.REMAP_GAME_UNMATCHED, provider: providerRowOf(from) },
      { kind: ProviderSyncFindingKind.REMAP_PLAYER_UNMATCHED, provider: providerRowOf(to) },
    ];
    for (const { kind, provider } of resolveSubjects) {
      await this.deps.findings.resolveOfLeagueOfProviderNotSeenSince(provider, { kind, sportLeagueId: to.sportLeagueId, lastSeenBefore: runStartedAt });
    }
  }

  /**
   * M1: each Season's Games still without an id at the new provider, matched against one read of
   * that Season's games there. The matches are written in one go, and so is each event whose
   * matched Games all sit under one event there. A Season the new provider has no id for is left to its mapping
   * finding (`findMissingDataMappings`' REMAP_MAPPING_MISSING ERROR), which holds the switch until a
   * root admin enters the id (#2596).
   */
  /** Each Game's id at `from`, written for `to` unchanged: the same provider's id for the same game (#2678). */
  private async copyGames(from: RemapProviderMapping, to: RemapProviderMapping, seenEvent: (sportEventId: string) => void): Promise<{ mapped: number; unmatched: RemapGameUnmatched[] }> {
    const games = (await this.deps.remap.findGamesToRemap(from, to)).flatMap((season) => season.games)
      .map((game) => {
        seenEvent(game.sportEventId);
        return game;
      })
      .map((game) => ({ sportEventRoundMatchGameId: game.sportEventRoundMatchGameId, externalId: game.currentExternalId }));
    if (games.length > 0) await this.deps.remap.writeGameMappings(to, { games, events: [] });
    return { mapped: games.length, unmatched: [] };
  }

  private async remapGames(
    from: RemapProviderMapping,
    to: RemapProviderMapping,
    seasonGamesAt: (providerSeasonId: string) => Promise<ProviderSeasonGame[]>,
    seenEvent: (sportEventId: string) => void,
  ): Promise<{ mapped: number; unmatched: RemapGameUnmatched[] }> {
    const seasons = await this.deps.remap.findGamesToRemap(from, to);
    for (const game of seasons.flatMap((season) => season.games)) seenEvent(game.sportEventId);
    const unmatched: RemapGameUnmatched[] = [];
    const games: RemapGameMappingWrite['games'][number][] = [];
    const eventIdsThere = new Map<string, Set<string>>();
    for (const season of seasons) {
      if (season.providerSeasonIdAtTarget === null) continue;
      const feed = await seasonGamesAt(season.providerSeasonIdAtTarget);
      const matches = matchRemapGames(season.games, feed, to.sportLeague.timeZone);
      unmatched.push(...matches.unmatched);
      for (const { game, feed: theirs } of matches.matched) {
        games.push({ sportEventRoundMatchGameId: game.sportEventRoundMatchGameId, externalId: theirs.providerGameId });
        if (game.eventExternalIdAtTarget !== null) continue;
        eventIdsThere.set(game.sportEventId, (eventIdsThere.get(game.sportEventId) ?? new Set<string>()).add(theirs.providerEventId));
      }
    }
    if (games.length > 0) {
      await this.deps.remap.writeGameMappings(to, {
        games,
        // An event whose Games sit under more than one event there gets none: its finding says so.
        events: [...eventIdsThere].flatMap(([sportEventId, ids]) => (ids.size === 1 ? [...ids].map((externalId) => ({ sportEventId, externalId })) : [])),
      });
    }
    const mapped = games.length;
    return { mapped, unmatched };
  }

  /**
   * Each standing kickoff override on a Game the new provider has an id for (matched now, or before),
   * compared with that game's kickoff in the new feed by the fact's one equality, precision included
   * (#3288): what a provider change's preview shows
   * against each. One whose game the feed does not list is left out, so it reads as not read.
   */
  private async compareKickoffs(to: RemapProviderMapping, seasonGamesAt: (providerSeasonId: string) => Promise<ProviderSeasonGame[]>, seenEvent: (sportEventId: string) => void): Promise<RemapKickoffAgreement[]> {
    const overrides = await this.deps.remap.findKickoffOverridesAt(to);
    const agreements: RemapKickoffAgreement[] = [];
    for (const override of overrides) {
      seenEvent(override.sportEventId);
      if (override.externalIdAtTarget === null || override.providerSeasonIdAtTarget === null) continue;
      const theirs = (await seasonGamesAt(override.providerSeasonIdAtTarget)).find((game) => game.providerGameId === override.externalIdAtTarget);
      if (theirs === undefined) continue;
      agreements.push({ adminOverrideId: override.adminOverrideId, agrees: override.kickoff !== null && ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_KICKOFF].equal(override.kickoff, theirs.start) });
    }
    return agreements;
  }

  /**
   * M2: each of our players the new provider has no id for, matched on its roster for the current
   * Season only by the cross-reference id it states for him at the current provider, and only on
   * his team there. Names are never compared. Exactly one candidate, claimed by no other of our
   * players, is written; everyone else is left for a root admin's "map to".
   */
  private async remapPlayers(
    from: RemapProviderMapping,
    to: RemapProviderMapping,
    rosterAt: (providerSeasonId: string) => ProviderRosterPlayer[],
    seenPlayer: (participantId: string) => void,
  ): Promise<{ mapped: number; oursUnmatched: RemapPlayer[]; theirsUnmatched: ProviderRosterPlayer[] }> {
    const ours = await this.deps.remap.findPlayersToRemap(from, to);
    for (const player of ours.players) seenPlayer(player.participantId);
    const roster = ours.providerSeasonIdAtTarget === null ? [] : rosterAt(ours.providerSeasonIdAtTarget);
    const alreadyMapped = new Set(ours.externalIdsMappedAtTarget);
    const open = [...new Map(roster.filter((player) => !alreadyMapped.has(player.externalId)).map((player) => [player.externalId, player])).values()];
    // The id each states for its player at the current provider, by provider code.
    const statedIds = new Map(open.map((theirs) => [theirs.externalId, new Map((theirs.crossReferenceIds ?? []).map((ref) => [ref.providerCode, ref.externalId]))]));
    const candidatesOf = (player: RemapPlayer) => open.filter((theirs) => player.teamExternalIdAtTarget !== null
      && theirs.teamExternalId === player.teamExternalIdAtTarget
      && statedIds.get(theirs.externalId)?.get(from.providerCode) === player.currentExternalId);
    const single = ours.players.flatMap((player) => {
      const theirs = soleItem(candidatesOf(player));
      return theirs === undefined ? [] : [{ player, theirs }];
    });
    const claims = new Map<string, number>();
    for (const pair of single) claims.set(pair.theirs.externalId, (claims.get(pair.theirs.externalId) ?? 0) + 1);
    const matched = single.filter((pair) => claims.get(pair.theirs.externalId) === 1);
    if (matched.length > 0) {
      await this.deps.remap.writePlayerMappings(to, matched.map((pair) => ({ participantId: pair.player.participantId, externalId: pair.theirs.externalId })));
    }
    const matchedOurs = new Set(matched.map((pair) => pair.player.participantId));
    const matchedTheirs = new Set(matched.map((pair) => pair.theirs.externalId));
    return {
      mapped: matched.length,
      oursUnmatched: ours.players.filter((player) => !matchedOurs.has(player.participantId)),
      theirsUnmatched: open.filter((player) => !matchedTheirs.has(player.externalId)),
    };
  }
}
