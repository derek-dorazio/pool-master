import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../../core/clock';
import type { ProviderDefinitionMappingCounts, SportLeagueParticipantRepository, RemapGameMappingWrite, RemapPlayer, RemapProviderMapping, SportEventRepository } from '@poolmaster/shared/db';
import { CodedError, AdminOverrideFact, providerRowOf, syncMappingsOf, syncProviderOf, ProviderSyncKind, type RemapKickoffAgreement, ProviderSyncFindingKind, ProviderSyncFindingReason, ProviderSyncFindingSeverity, type BackgroundJobRequest, type ProviderSyncFindingRaise, type SportLeagueSyncProviders, type SportLeagueProviderMapping, soleItem } from '@poolmaster/shared/domain';
import type { OwnRequestJobs } from '../../background-jobs/background-job-queue';
import type { ProviderSeasonScheduleReader } from '../../events/provider-season-schedule-reader';
import type { ProviderRosterPlayer, ProviderSeasonGame } from '../core/provider-interface';
import type { FeedRows } from '../core/sync-write-diagnostics';
import type { ProviderSyncFindingService } from '../findings/provider-sync-finding-service';
import type { ProviderIdentityMappingService } from '../provider-identity-mapping-service';
import type { SportLeagueService } from '../../sport-catalog/sport-league-service';
import type { ProviderRemapRows } from './provider-remap-rows';
import { remapProviderJob, type RemapProviderJobPayload } from './provider-remap-job-requests';
import { matchRemapGames, type RemapGameUnmatched } from './remap-game-match';
import { isRemapTarget } from './remap-target';
import { ADMIN_OVERRIDE_FACT_POLICIES } from '../../admin-overrides/fact-policies';
import { ServerBusyError } from '../../../core/unit-of-work';
import type { FailedJobPart, JobPart, JobParts } from '../../background-jobs/background-job-runner';
import type { SportLeagueSyncReads } from '../../sport-catalog/sport-league-sync-reader';

export interface ProviderRemapServiceDeps {
  /** The switch, not the re-map, reads the newest re-map's status. */
  remap: Pick<ProviderRemapRows, 'findMapping' | 'findMappingOfProviderLeague' | 'findSeasonIds' | 'findKickoffOverridesAt' | 'findMissingDataMappings' | 'findGamesToRemap' | 'findEventsUnmappedAt' | 'findPlayersToRemap' | 'writePlayerMappings' | 'findConfirmedSlotGamesToRemap' | 'writeConfirmedSlotGames' | 'writeGameMappings'>;
  sportLeagues: Pick<SportLeagueSyncReads, 'findSyncProvidersOf'>;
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
  eventRows: Pick<SportEventRepository, 'lockForWrite'>;
  /** The lock of the players the switch maps. */
  participants: Pick<SportLeagueParticipantRepository, 'lockForFacts'>;
  /** Builds a root admin's re-map, which its route starts (#3152). */
  ownRequestJobs: OwnRequestJobs;
  logger?: FastifyBaseLogger;
  now: Clock;
}

/**
 * What one re-map run found. `kickoffOverrides` is read back by a provider change's preview through
 * `RemapProviderJobKickoffsSchema` (#3288); the counts are its report on Activity.
 */
export interface ProviderRemapResult {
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

/** What one part of a re-map found: the close adds up the parts that committed (#3005). */
type RemapTally = ProviderRemapResult['result'];

/** The parts' tallies added up; a count no part gave is 0. */
function talliedOf(parts: readonly Partial<RemapTally>[]): RemapTally {
  return parts.reduce<RemapTally>((sum, part) => ({
    missingMappings: sum.missingMappings + (part.missingMappings ?? 0),
    gamesMapped: sum.gamesMapped + (part.gamesMapped ?? 0),
    gamesUnmatched: sum.gamesUnmatched + (part.gamesUnmatched ?? 0),
    eventsUnmapped: sum.eventsUnmapped + (part.eventsUnmapped ?? 0),
    slotGamesConfirmed: sum.slotGamesConfirmed + (part.slotGamesConfirmed ?? 0),
    slotGamesUnmatched: sum.slotGamesUnmatched + (part.slotGamesUnmatched ?? 0),
    playersMapped: sum.playersMapped + (part.playersMapped ?? 0),
    playersUnmatched: sum.playersUnmatched + (part.playersUnmatched ?? 0),
    kickoffOverrides: [...sum.kickoffOverrides, ...(part.kickoffOverrides ?? [])],
    identityMappingsAdded: part.identityMappingsAdded ?? sum.identityMappingsAdded,
  }), NOTHING.result);
}

/**
 * What a re-map's plan saw of one Season (#3005): the events its part locks, and the new
 * provider's id for the Season, whose games its fetch reads when it matches or compares any.
 */
interface RemapSeasonPlan {
  sportLeagueSeasonId: string;
  providerSeasonIdAtTarget: string | null;
  readsFeed: boolean;
  sportEventIds: Set<string>;
}

/**
 * The findings one part raises, each an ERROR of the current provider's (#2677): the values are
 * the current feed's and the rows ours, since no feed sent a name for them, and why each was
 * raised is its typed reason, never a sentence.
 */
function remapRaisesOf(payload: RemapProviderJobPayload, from: RemapProviderMapping) {
  const raises: ProviderSyncFindingRaise[] = [];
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
  return { raises, raise };
}

/** The league changed between the plan and a part's write: the part writes nothing, and the job's retry plans again. */
function changedSinceFetch(payload: RemapProviderJobPayload, what: string): ServerBusyError {
  return new ServerBusyError(new Error(`Sport league ${payload.sportLeagueId}'s ${what} changed between the re-map's plan and its write.`));
}

/**
 * The new provider's roster, whole: a player of ours is matched when exactly one of its players is
 * his, so a row that could not be read fails the part rather than leaving him unmatched for it.
 */
function wholeRosterOf({ rows, failedRows }: FeedRows<ProviderRosterPlayer>): ProviderRosterPlayer[] {
  const [first] = failedRows;
  if (first !== undefined) throw new Error(`The new provider's roster has ${String(failedRows.length)} rows that could not be read, the first: ${first.error}`);
  return rows;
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
   * 422 PROVIDER_SPORT_MISMATCH, 409 PROVIDER_NOT_RUNNING. A refusal maps nothing.
   */
  async remapJob(input: { sportLeagueId: string; syncProviderLeagueId: string; syncKinds?: readonly ProviderSyncKind[] }): Promise<BackgroundJobRequest> {
    const league = await this.deps.sportLeagues.findSyncProvidersOf(input.sportLeagueId);
    if (league === null) throw new CodedError('SPORT_LEAGUE_NOT_FOUND', `Sport league ${input.sportLeagueId} was not found.`);
    const syncKinds = Object.values(ProviderSyncKind).filter((kind) => (input.syncKinds === undefined ? syncProviderOf(league, kind) !== null : input.syncKinds.includes(kind)));
    const current = this.currentMappingOf(league, syncKinds);
    if (current === 'DIFFER') {
      throw new CodedError('PROVIDER_REMAP_KINDS_DIFFER', `${league.name}'s ${syncKinds.join(', ')} read different provider leagues now: re-map them one provider league at a time.`);
    }
    if (current === null || syncKinds.length === 0 || !isRemapTarget({ currentProviderLeagueId: current.providerLeagueId, providerLeagueId: input.syncProviderLeagueId })) {
      throw new CodedError('PROVIDER_REMAP_NOT_A_SWITCH', `${league.name} does not sync ${syncKinds.join(', ')} from another provider league than ${input.syncProviderLeagueId}, so there is nothing to re-map.`);
    }
    // The re-map is the first step of preparing a provider league for the league: it maps the league
    // to it when it is not yet, refused as choosing it for a sync is (#3288). It selects no sync.
    await this.deps.providerLeagues.mapForRemap(league, input.syncProviderLeagueId);
    const to = await this.deps.remap.findMappingOfProviderLeague(league.id, input.syncProviderLeagueId);
    if (to === null) throw new CodedError('PROVIDER_LEAGUE_NOT_FOUND', `${league.name} is not mapped to provider league ${input.syncProviderLeagueId}.`);
    // Its start is the request's: ADMIN, with the root admin who asked.
    return remapProviderJob(this.deps.ownRequestJobs, { sportLeagueId: league.id, sportLeagueProviderMappingId: to.id, fromSportLeagueProviderMappingId: current.id }, {});
  }

  /**
   * The one mapping `syncKinds` all read now (#3288); null when one of them reads none, and DIFFER
   * when they read different mappings.
   */
  private currentMappingOf(league: SportLeagueSyncProviders, syncKinds: readonly ProviderSyncKind[]): SportLeagueProviderMapping | null | 'DIFFER' {
    const mappings = syncKinds.map((kind) => syncProviderOf(league, kind));
    if (mappings.some((mapping) => mapping === null)) return null;
    const ids = new Set(mappings.map((mapping) => mapping?.id));
    return ids.size > 1 ? 'DIFFER' : mappings[0] ?? null;
  }

  /**
   * @jobRunner REMAP_PROVIDER
   *
   * The re-map in parts (#3005), each part's write in a unit of its own, so no unit holds more
   * than one Season's events or the roster's players. The plan reads, with no unit of work open,
   * what there is to re-map in each Season and of the roster, and answers:
   *
   * - `mappings`: the data mappings the new provider league lacks, raised. It takes no lock.
   * - `season:<id>`, one per Season with anything to re-map: its fetch reads the new provider's
   *   games of the Season; its write locks the Season's events the plan saw, in id order, then
   *   matches its Games, confirms its slot games, raises its unmapped events and compares its
   *   kickoff overrides.
   * - `roster`, when the new provider is another one: its fetch reads the new provider's roster;
   *   its write locks the players the plan saw, in id order, then maps them.
   *
   * Every part maps only what the new mapping still lacks and writes each row skipping one there
   * already, so a retry after a failed part finishes the re-map and writes nothing twice. The close
   * adds up the parts that committed and, only when none failed, resolves what an earlier run
   * raised and this one did not: a re-map with a failed part fails the job, which the switch reads
   * as not finished (`findLatestRemap`'s status is SUCCEEDED only once the close has committed).
   * A row a part meets that the plan did not see (an event or a player new since, or a Season
   * whose games its fetch did not read) means the league changed under it: the part writes
   * nothing and fails with ServerBusyError, and the job's retry plans again.
   */
  async parts(payload: RemapProviderJobPayload): Promise<JobParts> {
    const runStartedAt = this.deps.now();
    const pair = await this.mappingsOf(payload);
    if (pair === null) return { parts: [], close: () => this.closeWithNothing(payload) };
    const { from, to } = pair;
    const committed = new Map<string, Partial<RemapTally>>();
    // The Seasons the plan gave a part (#3684): null onto a provider naming our keys, which plans none.
    const planned: { seasonIds: ReadonlySet<string> | null } = { seasonIds: null };
    const close = (failed: readonly FailedJobPart[]) => this.close(payload, pair, runStartedAt, { committed, failed, plannedSeasonIds: planned.seasonIds });
    if (to.providerLeague.provider.namesOurKeys) {
      return { parts: [{ name: 'identity', write: () => this.writeIdentity(to, (tally) => committed.set('identity', tally)) }], close };
    }
    const sameProvider = from.providerRowId === to.providerRowId;
    const seasonIds = await this.deps.remap.findSeasonIds(payload.sportLeagueId);
    const [games, overrides, unmapped, confirmed, players] = await Promise.all([
      this.deps.remap.findGamesToRemap(from, to, seasonIds),
      this.deps.remap.findKickoffOverridesAt(to, seasonIds),
      sameProvider ? Promise.resolve([]) : this.deps.remap.findEventsUnmappedAt(from, to, seasonIds),
      this.deps.remap.findConfirmedSlotGamesToRemap(from, to, seasonIds),
      sameProvider ? Promise.resolve(null) : this.deps.remap.findPlayersToRemap(from, to),
    ]);
    const plans = new Map<string, RemapSeasonPlan>();
    const planOf = (sportLeagueSeasonId: string): RemapSeasonPlan => {
      const plan = plans.get(sportLeagueSeasonId) ?? { sportLeagueSeasonId, providerSeasonIdAtTarget: null, readsFeed: false, sportEventIds: new Set<string>() };
      plans.set(sportLeagueSeasonId, plan);
      return plan;
    };
    for (const season of games) {
      const plan = planOf(season.sportLeagueSeasonId);
      plan.providerSeasonIdAtTarget = season.providerSeasonIdAtTarget;
      // Within one provider the Games' ids are copied, not matched (#2678), so no Season of theirs is read for them.
      if (!sameProvider && season.providerSeasonIdAtTarget !== null) plan.readsFeed = true;
      for (const game of season.games) plan.sportEventIds.add(game.sportEventId);
    }
    for (const override of overrides) {
      const plan = planOf(override.sportLeagueSeasonId);
      plan.sportEventIds.add(override.sportEventId);
      // Every override's Season, matched or not: the write may match its Game before it compares it.
      if (override.providerSeasonIdAtTarget === null) continue;
      plan.providerSeasonIdAtTarget = override.providerSeasonIdAtTarget;
      plan.readsFeed = true;
    }
    for (const event of unmapped) planOf(event.sportLeagueSeasonId).sportEventIds.add(event.sportEventId);
    for (const game of confirmed) planOf(game.sportLeagueSeasonId);
    planned.seasonIds = new Set(plans.keys());
    const seasonParts = seasonIds.flatMap((sportLeagueSeasonId): JobPart[] => {
      const plan = plans.get(sportLeagueSeasonId);
      if (plan === undefined) return [];
      const name = `season:${sportLeagueSeasonId}`;
      return [{
        name,
        fetch: async () => {
          const feed = plan.readsFeed && plan.providerSeasonIdAtTarget !== null ? await this.deps.schedule.listSeasonGamesAt(to.sportLeague, to, plan.providerSeasonIdAtTarget) : null;
          return () => this.writeSeason(payload, pair, plan, feed, (tally) => committed.set(name, tally));
        },
      }];
    });
    // The players the plan saw: the roster's part locks these, and fails on any other.
    const lockedPlayers = new Set(players?.players.map((player) => player.participantId) ?? []);
    const rosterPart: JobPart[] = players === null ? [] : [{
      name: 'roster',
      fetch: async () => {
        const rosterSeasonId = players.providerSeasonIdAtTarget;
        const roster = rosterSeasonId === null ? null : { providerSeasonId: rosterSeasonId, players: wholeRosterOf(await this.deps.schedule.listSeasonRosterAt(to.sportLeague, to, rosterSeasonId)) };
        return () => this.writeRoster(payload, pair, lockedPlayers, roster, (tally) => committed.set('roster', tally));
      },
    }];
    const mappingsPart: JobPart = { name: 'mappings', write: () => this.writeMissingMappings(payload, pair, (tally) => committed.set('mappings', tally)) };
    return { parts: [mappingsPart, ...seasonParts, ...rosterPart], close };
  }

  /** The mapping re-mapped from and the one onto, or null when there is no other mapping to re-map onto. */
  private async mappingsOf(payload: RemapProviderJobPayload): Promise<{ from: RemapProviderMapping; to: RemapProviderMapping } | null> {
    const league = await this.deps.sportLeagues.findSyncProvidersOf(payload.sportLeagueId);
    // The mapping re-mapped from, while some sync still reads it: they may have switched since it was queued.
    const stillRead = league !== null && syncMappingsOf(league).some((mapping) => mapping.id === payload.fromSportLeagueProviderMappingId);
    const fromId = stillRead ? payload.fromSportLeagueProviderMappingId : null;
    const to = await this.deps.remap.findMapping(payload.sportLeagueId, payload.sportLeagueProviderMappingId);
    const from = fromId === null ? null : await this.deps.remap.findMapping(payload.sportLeagueId, fromId);
    return from === null || to === null || from.id === to.id ? null : { from, to };
  }

  /**
   * The close of a re-map that found no other mapping: it reads the mappings again, and one there
   * now means the league changed since the plan, so the retry plans again.
   */
  private async closeWithNothing(payload: RemapProviderJobPayload): Promise<ProviderRemapResult> {
    if (await this.mappingsOf(payload) !== null) throw changedSinceFetch(payload, 'its mappings');
    this.deps.logger?.info({ action: 'ingestion.remap.nothingToRemap', ...payload }, 'A provider re-map found no other mapping to re-map onto');
    return NOTHING;
  }

  /**
   * The re-map's close: the outcome of the parts that committed, and with none failed, each
   * finding an earlier run raised that this one did not see resolved. With a part failed the
   * job fails after it, and the findings of the part that failed stand until a run sees them.
   * With none failed it first reads again the Seasons the plan gave no part, a Season made since
   * included (#3684): one that has something to re-map now means the league changed during the
   * run, so the close throws, the run is not SUCCEEDED, and the job's retry plans again.
   */
  private async close(
    payload: RemapProviderJobPayload,
    pair: { from: RemapProviderMapping; to: RemapProviderMapping },
    runStartedAt: Date,
    { committed, failed, plannedSeasonIds }: { committed: ReadonlyMap<string, Partial<RemapTally>>; failed: readonly FailedJobPart[]; plannedSeasonIds: ReadonlySet<string> | null },
  ): Promise<ProviderRemapResult> {
    const { from, to } = pair;
    const failedNames = new Set(failed.map((part) => part.name));
    const tally = talliedOf([...committed].flatMap(([name, part]) => (failedNames.has(name) ? [] : [part])));
    if (failed.length === 0 && plannedSeasonIds !== null) await this.assertNothingUnplanned(payload, pair, plannedSeasonIds);
    if (failed.length === 0) await this.resolveNotSeen(from, to, runStartedAt);
    const result = tally;
    const changedCount = result.identityMappingsAdded === null
      ? result.gamesMapped + result.slotGamesConfirmed + result.playersMapped
      : Object.values(result.identityMappingsAdded).reduce((sum, count) => sum + count, 0);
    this.deps.logger?.info({ action: 'ingestion.remap.checked', ...payload, ...result, kickoffOverrides: result.kickoffOverrides.length, partsFailed: [...failedNames] }, 'Re-mapped a sport league onto another provider league');
    return { changedCount, result };
  }

  /** Throws when a Season the plan gave no part has something to re-map now: the league changed during the run (#3684). */
  private async assertNothingUnplanned(payload: RemapProviderJobPayload, { from, to }: { from: RemapProviderMapping; to: RemapProviderMapping }, plannedSeasonIds: ReadonlySet<string>): Promise<void> {
    const unplanned = (await this.deps.remap.findSeasonIds(payload.sportLeagueId)).filter((sportLeagueSeasonId) => !plannedSeasonIds.has(sportLeagueSeasonId));
    if (unplanned.length === 0) return;
    const sameProvider = from.providerRowId === to.providerRowId;
    const found = await Promise.all([
      this.deps.remap.findGamesToRemap(from, to, unplanned),
      this.deps.remap.findKickoffOverridesAt(to, unplanned),
      sameProvider ? Promise.resolve([]) : this.deps.remap.findEventsUnmappedAt(from, to, unplanned),
      this.deps.remap.findConfirmedSlotGamesToRemap(from, to, unplanned),
    ]);
    const changed = found.flat().map((row) => row.sportLeagueSeasonId).at(0);
    if (changed !== undefined) throw changedSinceFetch(payload, `Season ${changed}`);
  }

  /** The `mappings` part: each data mapping the new provider league lacks, an ERROR naming the current provider's value. */
  private async writeMissingMappings(payload: RemapProviderJobPayload, { from, to }: { from: RemapProviderMapping; to: RemapProviderMapping }, done: (tally: Partial<RemapTally>) => void): Promise<void> {
    const { raises, raise } = remapRaisesOf(payload, from);
    const missing = await this.deps.remap.findMissingDataMappings(from, to);
    for (const value of missing) {
      raise(ProviderSyncFindingKind.REMAP_MAPPING_MISSING, { sportEventId: null, providerValue: value.providerValue, providerSeasonPlace: value.providerSeasonPlace, participantId: value.participantId }, { reason: value.reason });
    }
    await this.deps.findings.raise(raises);
    done({ missingMappings: missing.length });
  }

  /**
   * A Season's part: locks the Season's events the plan saw, in id order, then reads again every
   * row it decides on and writes the Season's Game, event and slot game mappings and findings.
   */
  private async writeSeason(
    payload: RemapProviderJobPayload,
    { from, to }: { from: RemapProviderMapping; to: RemapProviderMapping },
    plan: RemapSeasonPlan,
    feed: ProviderSeasonGame[] | null,
    done: (tally: Partial<RemapTally>) => void,
  ): Promise<void> {
    if (plan.sportEventIds.size > 0) await this.deps.eventRows.lockForWrite([...plan.sportEventIds]);
    const seasonIds = [plan.sportLeagueSeasonId];
    const seenEvent = (sportEventId: string) => {
      if (!plan.sportEventIds.has(sportEventId)) throw changedSinceFetch(payload, `event ${sportEventId}`);
    };
    const seasonGamesAt = (providerSeasonId: string) => {
      if (feed === null || providerSeasonId !== plan.providerSeasonIdAtTarget) throw changedSinceFetch(payload, `provider Season ${providerSeasonId}`);
      return Promise.resolve(feed);
    };
    const { raises, raise } = remapRaisesOf(payload, from);

    // Two provider leagues of one provider send the same ids, but a game id is one league mapping's
    // (#2678): a switch within one provider copies each Game's id to the new mapping as it is.
    const sameProvider = from.providerRowId === to.providerRowId;
    const games = sameProvider ? await this.copyGames(from, to, seasonIds, seenEvent) : await this.remapGames(from, to, seasonIds, seasonGamesAt, seenEvent);
    for (const unmatched of games.unmatched) {
      raise(ProviderSyncFindingKind.REMAP_GAME_UNMATCHED, { sportEventId: unmatched.game.sportEventId, providerValue: unmatched.game.currentExternalId, providerSeasonPlace: null, participantId: null }, unmatchedReason(unmatched));
    }
    // M3: a game a root admin confirmed on a slot is confirmed for the new mapping as the same game.
    const confirmed = await this.deps.remap.findConfirmedSlotGamesToRemap(from, to, seasonIds);
    const reconfirmed = confirmed.flatMap((game) => (game.externalIdAtTarget === null ? [] : [{ seasonSlotId: game.seasonSlotId, externalId: game.externalIdAtTarget }]));
    if (reconfirmed.length > 0) await this.deps.remap.writeConfirmedSlotGames(to, reconfirmed);
    for (const game of confirmed.filter((each) => each.externalIdAtTarget === null)) {
      raise(ProviderSyncFindingKind.REMAP_GAME_UNMATCHED, { sportEventId: null, providerValue: game.currentExternalId, providerSeasonPlace: null, participantId: null, seasonSlotId: game.seasonSlotId }, { reason: ProviderSyncFindingReason.SLOT_GAME_NOT_MATCHED });
    }
    const unmappedEvents = sameProvider ? [] : await this.deps.remap.findEventsUnmappedAt(from, to, seasonIds);
    for (const event of unmappedEvents) seenEvent(event.sportEventId);
    for (const event of unmappedEvents) {
      raise(ProviderSyncFindingKind.REMAP_MAPPING_MISSING, { sportEventId: event.sportEventId, providerValue: event.currentExternalId, providerSeasonPlace: null, participantId: null }, { reason: ProviderSyncFindingReason.EVENT_NOT_AT_TARGET });
    }
    const kickoffOverrides = await this.compareKickoffs(to, seasonIds, seasonGamesAt, seenEvent);
    await this.deps.findings.raise(raises);
    done({
      gamesMapped: games.mapped,
      gamesUnmatched: games.unmatched.length,
      eventsUnmapped: unmappedEvents.length,
      slotGamesConfirmed: reconfirmed.length,
      slotGamesUnmatched: confirmed.length - reconfirmed.length,
      kickoffOverrides,
    });
  }

  /**
   * The roster's part: locks the players the plan saw, in id order, then reads them again, maps
   * each the new roster states, and raises the rest.
   */
  private async writeRoster(
    payload: RemapProviderJobPayload,
    { from, to }: { from: RemapProviderMapping; to: RemapProviderMapping },
    lockedPlayers: ReadonlySet<string>,
    roster: { providerSeasonId: string; players: ProviderRosterPlayer[] } | null,
    done: (tally: Partial<RemapTally>) => void,
  ): Promise<void> {
    if (lockedPlayers.size > 0) await this.deps.participants.lockForFacts([...lockedPlayers]);
    const rosterAt = (providerSeasonId: string) => {
      if (roster?.providerSeasonId !== providerSeasonId) throw changedSinceFetch(payload, `the roster of provider Season ${providerSeasonId}`);
      return roster.players;
    };
    const players = await this.remapPlayers(from, to, rosterAt, (participantId) => {
      if (!lockedPlayers.has(participantId)) throw changedSinceFetch(payload, `player ${participantId}`);
    });
    const { raises, raise } = remapRaisesOf(payload, from);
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
    done({ playersMapped: players.mapped, playersUnmatched: players.theirsUnmatched.length });
  }

  /**
   * A re-map onto a provider naming our keys (#3288 slice c3): there is nothing to translate, since
   * the new provider's id for each Season, event, participant and Game is its own, so it matches
   * nothing and reads no feed or document. Its one part writes those ids, and the definitions' keys,
   * through the identity action's own function, and raises nothing; the close resolves what an
   * earlier run raised.
   */
  private async writeIdentity(to: RemapProviderMapping, done: (tally: Partial<RemapTally>) => void): Promise<void> {
    const added = await this.deps.identity.applyAt(to.sportLeagueId, { sportLeagueProviderMappingId: to.id, providerRowId: to.providerRowId, providerCode: to.providerCode });
    this.deps.logger?.info({ action: 'ingestion.remap.identityWritten', sportLeagueId: to.sportLeagueId, sportLeagueProviderMappingId: to.id, added }, 'Re-mapped a sport league onto a provider naming our keys');
    done({ identityMappingsAdded: added });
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
  private async copyGames(from: RemapProviderMapping, to: RemapProviderMapping, seasonIds: readonly string[], seenEvent: (sportEventId: string) => void): Promise<{ mapped: number; unmatched: RemapGameUnmatched[] }> {
    const games = (await this.deps.remap.findGamesToRemap(from, to, seasonIds)).flatMap((season) => season.games)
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
    seasonIds: readonly string[],
    seasonGamesAt: (providerSeasonId: string) => Promise<ProviderSeasonGame[]>,
    seenEvent: (sportEventId: string) => void,
  ): Promise<{ mapped: number; unmatched: RemapGameUnmatched[] }> {
    const seasons = await this.deps.remap.findGamesToRemap(from, to, seasonIds);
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
  private async compareKickoffs(
    to: RemapProviderMapping,
    seasonIds: readonly string[],
    seasonGamesAt: (providerSeasonId: string) => Promise<ProviderSeasonGame[]>,
    seenEvent: (sportEventId: string) => void,
  ): Promise<RemapKickoffAgreement[]> {
    const overrides = await this.deps.remap.findKickoffOverridesAt(to, seasonIds);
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
