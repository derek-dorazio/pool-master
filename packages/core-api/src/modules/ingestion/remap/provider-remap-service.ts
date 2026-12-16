import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../../core/clock';
import type { ProviderRemapRepository, RemapGameMappingWrite, RemapPlayer, RemapProviderMapping } from '@poolmaster/shared/db';
import { syncProviderOf, ProviderSyncKind, JobTrigger, ProviderSyncFindingKind, ProviderSyncFindingReason, ProviderSyncFindingSeverity, type BackgroundJob, type ProviderSyncFindingRaise, type SportLeague } from '@poolmaster/shared/domain';
import type { ApiErrorCode } from '@poolmaster/contract';
import type { BackgroundJobQueue } from '../../background-jobs/background-job-queue';
import type { ProviderSeasonScheduleReader } from '../../events/provider-season-schedule-reader';
import type { ProviderRosterPlayer } from '../core/provider-interface';
import type { ProviderSyncFindingService } from '../findings/provider-sync-finding-service';
import { remapProviderJob, type RemapProviderJobPayload } from './provider-remap-job-requests';
import { matchRemapGames, type RemapGameUnmatched } from './remap-game-match';
import { isRemapTarget } from './remap-target';

export interface ProviderRemapServiceDeps {
  /** The switch, not the re-map, reads the newest re-map's status; the settings list reads the mapped provider leagues. */
  remap: Omit<ProviderRemapRepository, 'findLatestRemapStatus' | 'findMappedProviderLeagueIds'>;
  sportLeagues: { findById(id: string): Promise<SportLeague | null> };
  schedule: Pick<ProviderSeasonScheduleReader, 'listSeasonGamesAt' | 'listSeasonRosterAt'>;
  findings: Pick<ProviderSyncFindingService, 'raise' | 'resolveLeagueKindOfProviderNotSeenSince'>;
  jobs: Pick<BackgroundJobQueue, 'request' | 'enqueueRequestReturning'>;
  logger?: FastifyBaseLogger;
  now: Clock;
}

class ProviderRemapError extends Error {
  constructor(message: string, readonly code: ApiErrorCode, readonly statusCode: number) {
    super(message);
    this.name = 'ProviderRemapError';
  }
}

/** What one re-map run found. */
interface ProviderRemapResult {
  changedCount: number;
  result: { missingMappings: number; gamesMapped: number; gamesUnmatched: number; eventsUnmapped: number; slotGamesConfirmed: number; slotGamesUnmatched: number; playersMapped: number; playersUnmatched: number };
}

const NOTHING: ProviderRemapResult = { changedCount: 0, result: { missingMappings: 0, gamesMapped: 0, gamesUnmatched: 0, eventsUnmapped: 0, slotGamesConfirmed: 0, slotGamesUnmatched: 0, playersMapped: 0, playersUnmatched: 0 } };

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
   * A root admin's Run re-mapping (#2032): queues the league's re-map onto one of its other
   * provider leagues and answers the job, or the one already waiting for it. 404
   * SPORT_LEAGUE_NOT_FOUND, or PROVIDER_LEAGUE_NOT_FOUND for a provider league the league is not
   * mapped to; 422 PROVIDER_REMAP_NOT_A_SWITCH when the league syncs from none, or from that one.
   */
  async queue(input: { sportLeagueId: string; syncProviderLeagueId: string; requestedByUserId: string }): Promise<BackgroundJob> {
    const league = await this.deps.sportLeagues.findById(input.sportLeagueId);
    if (league === null) throw new ProviderRemapError(`Sport league ${input.sportLeagueId} was not found.`, 'SPORT_LEAGUE_NOT_FOUND', 404);
    const to = await this.deps.remap.findMappingOfProviderLeague(league.id, input.syncProviderLeagueId);
    if (to === null) throw new ProviderRemapError(`${league.name} is not mapped to provider league ${input.syncProviderLeagueId}.`, 'PROVIDER_LEAGUE_NOT_FOUND', 404);
    if (!isRemapTarget({ selectedProviderLeagueId: syncProviderOf(league, ProviderSyncKind.EVENTS)?.providerLeagueId ?? null, providerLeagueId: to.providerLeagueId, mapped: true })) {
      throw new ProviderRemapError(`${league.name} does not sync from another provider league than ${to.providerLeagueName}, so there is nothing to re-map.`, 'PROVIDER_REMAP_NOT_A_SWITCH', 422);
    }
    // poolmaster-allow-direct-job: a root admin's Run re-mapping starts the league's re-map
    return this.deps.jobs.enqueueRequestReturning(remapProviderJob(this.deps.jobs, { sportLeagueId: league.id, sportLeagueProviderMappingId: to.id }, {
      start: { trigger: JobTrigger.ADMIN, startedByUserId: input.requestedByUserId },
      providerCode: to.providerCode,
    }));
  }

  async run(payload: RemapProviderJobPayload): Promise<ProviderRemapResult> {
    const runStartedAt = this.deps.now();
    const league = await this.deps.sportLeagues.findById(payload.sportLeagueId);
    const fromId = (league === null ? null : syncProviderOf(league, ProviderSyncKind.EVENTS)?.id ?? null);
    const to = await this.deps.remap.findMapping(payload.sportLeagueId, payload.sportLeagueProviderMappingId);
    const from = fromId === null ? null : await this.deps.remap.findMapping(payload.sportLeagueId, fromId);
    if (from === null || to === null || from.id === to.id) {
      this.deps.logger?.info({ action: 'ingestion.remap.nothingToRemap', ...payload, from: fromId }, 'A provider re-map found no other mapping to re-map onto');
      return NOTHING;
    }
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
    const games = sameProvider ? await this.copyGames(from, to) : await this.remapGames(from, to);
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
    for (const event of unmappedEvents) {
      raise(ProviderSyncFindingKind.REMAP_MAPPING_MISSING, { sportEventId: event.sportEventId, providerValue: event.currentExternalId, providerSeasonPlace: null, participantId: null }, { reason: ProviderSyncFindingReason.EVENT_NOT_AT_TARGET });
    }
    // Player mappings are keyed by provider too, so a switch within one provider keeps them all.
    const players = sameProvider ? { mapped: 0, oursUnmatched: [], theirsUnmatched: [] } : await this.remapPlayers(from, to);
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

    await this.deps.findings.raise(raises);
    const resolveSubjects = [
      { kind: ProviderSyncFindingKind.REMAP_MAPPING_MISSING, providerId: from.providerRowId },
      { kind: ProviderSyncFindingKind.REMAP_GAME_UNMATCHED, providerId: from.providerRowId },
      { kind: ProviderSyncFindingKind.REMAP_PLAYER_UNMATCHED, providerId: to.providerRowId },
    ];
    for (const subject of resolveSubjects) {
      await this.deps.findings.resolveLeagueKindOfProviderNotSeenSince({ ...subject, sportLeagueId: payload.sportLeagueId, runStartedAt });
    }
    const result = {
      missingMappings: missing.length,
      gamesMapped: games.mapped,
      gamesUnmatched: games.unmatched.length,
      eventsUnmapped: unmappedEvents.length,
      slotGamesConfirmed: reconfirmed.length,
      slotGamesUnmatched: confirmed.length - reconfirmed.length,
      playersMapped: players.mapped,
      playersUnmatched: players.theirsUnmatched.length,
    };
    this.deps.logger?.info({ action: 'ingestion.remap.checked', ...payload, ...result }, 'Re-mapped a sport league onto another provider league');
    return { changedCount: games.mapped + reconfirmed.length + players.mapped, result };
  }

  /**
   * M1: each Season's Games still without an id at the new provider, matched against one read of
   * that Season's games there. The matches are written in one go, and so is each event whose
   * matched Games all sit under one event there. A Season the new provider has no id for is left to its mapping
   * finding (`findMissingDataMappings`' REMAP_MAPPING_MISSING ERROR), which holds the switch until a
   * root admin enters the id (#2596).
   */
  /** Each Game's id at `from`, written for `to` unchanged: the same provider's id for the same game (#2678). */
  private async copyGames(from: RemapProviderMapping, to: RemapProviderMapping): Promise<{ mapped: number; unmatched: RemapGameUnmatched[] }> {
    const games = (await this.deps.remap.findGamesToRemap(from, to)).flatMap((season) => season.games)
      .map((game) => ({ sportEventRoundMatchGameId: game.sportEventRoundMatchGameId, externalId: game.currentExternalId }));
    if (games.length > 0) await this.deps.remap.writeGameMappings(to, { games, events: [] });
    return { mapped: games.length, unmatched: [] };
  }

  private async remapGames(from: RemapProviderMapping, to: RemapProviderMapping): Promise<{ mapped: number; unmatched: RemapGameUnmatched[] }> {
    const seasons = await this.deps.remap.findGamesToRemap(from, to);
    const unmatched: RemapGameUnmatched[] = [];
    const games: RemapGameMappingWrite['games'][number][] = [];
    const eventIdsThere = new Map<string, Set<string>>();
    for (const season of seasons) {
      if (season.providerSeasonIdAtTarget === null) continue;
      const feed = await this.deps.schedule.listSeasonGamesAt(to.sportLeague, to, season.providerSeasonIdAtTarget);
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
   * M2: each of our players the new provider has no id for, matched on its roster for the current
   * Season only by the cross-reference id it states for him at the current provider, and only on
   * his team there. Names are never compared. Exactly one candidate, claimed by no other of our
   * players, is written; everyone else is left for a root admin's "map to".
   */
  private async remapPlayers(from: RemapProviderMapping, to: RemapProviderMapping): Promise<{ mapped: number; oursUnmatched: RemapPlayer[]; theirsUnmatched: ProviderRosterPlayer[] }> {
    const ours = await this.deps.remap.findPlayersToRemap(from, to);
    const roster = ours.providerSeasonIdAtTarget === null ? [] : await this.deps.schedule.listSeasonRosterAt(to.sportLeague, to, ours.providerSeasonIdAtTarget);
    const alreadyMapped = new Set(ours.externalIdsMappedAtTarget);
    const open = [...new Map(roster.filter((player) => !alreadyMapped.has(player.externalId)).map((player) => [player.externalId, player])).values()];
    // The id each states for its player at the current provider, by provider code.
    const statedIds = new Map(open.map((theirs) => [theirs.externalId, new Map((theirs.crossReferenceIds ?? []).map((ref) => [ref.providerCode, ref.externalId]))]));
    const candidatesOf = (player: RemapPlayer) => open.filter((theirs) => player.teamExternalIdAtTarget !== null
      && theirs.teamExternalId === player.teamExternalIdAtTarget
      && statedIds.get(theirs.externalId)?.get(from.providerCode) === player.currentExternalId);
    const single = ours.players.flatMap((player) => {
      const candidates = candidatesOf(player);
      return candidates.length === 1 ? [{ player, theirs: candidates[0] }] : [];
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
