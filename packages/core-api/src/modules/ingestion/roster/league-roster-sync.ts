/**
 * A sport league's roster sync (#2025, plan §4), the ROSTER kind of the one sync framework: the
 * sync tick queues a SYNC_LEAGUE_ROSTER job for each synced league with a roster (its provider
 * mapping names the provider's codes for its positions), and the job reads the roster of the
 * league's current Season, asked for by the provider's own id for that Season, never a season
 * worked out from the clock.
 *
 * Each player the feed lists becomes a roster row naming their team and position by id:
 * - the team is the Season's team row (#2337) of the TEAM participant the feed's team id is mapped
 *   to. A team id no team is mapped from skips the player and raises one UNMAPPED_PARTICIPANT
 *   finding per league, Provider and id. A mapped team with no row in the Season's team list skips
 *   the player and raises one ROSTER_TEAM_NOT_IN_SEASON warning on that team (#2422), resolved by
 *   the first roster sync that no longer finds it so. The roster never makes a team or its Season row;
 * - the position is the league's position whose provider code is the feed's, and only one whose
 *   players can be picked into a field (`isFieldEligible`). A code with no row is not one of the
 *   league's positions (the provider codes are inclusion only), and a player with none, or with an
 *   ineligible position, is left off the roster.
 * A player the feed names for the first time becomes an individual participant of the league with
 * its mapping, unless a provider switch's re-map left him for a root admin to map (#2032): he is
 * left off until that finding is mapped, resolved or waived; one it names differently is renamed. A player the feed no longer lists keeps their
 * row and is never deleted: the row's `lastSeenAt` says when they were last listed.
 *
 * Each try records one ROSTER sync run, COMPLETED with what it wrote or FAILED with why. A league
 * the provider's plan refuses, or one no longer synced, fails the job at once; anything else is
 * tried again by the runner.
 */

import { randomUUID } from 'node:crypto';
import type { Clock } from '../../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type { RosterRowWrite, SportLeagueRepository, SportLeagueRosterRepository, SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import {
  syncProviderOf,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  ProviderSyncKind,
  ProviderSyncRunOutcomeCode,
  type BackgroundJobOutcome,
  type ProviderCode,
  type ProviderSyncRun,
} from '@poolmaster/shared/domain';
import { errorMessage } from '../../../core/error-message';
import { PermanentBackgroundJobError, type BackgroundJobContext } from '../../background-jobs/background-job-runner';
import type { DomainEvents } from '../../domain-events/domain-events';
import { DomainEventType } from '../../domain-events/domain-event';
import { ProviderSeasonScheduleError, type ProviderSeasonScheduleReader } from '../../events/provider-season-schedule-reader';
import type { ProviderRosterPlayer } from '../core/provider-interface';
import type { ProviderSyncFindingService } from '../findings/provider-sync-finding-service';
import type { ProviderSyncRunLedger } from '../persistence/provider-sync-run-ledger';
import type { SyncLeagueRosterJobPayload } from './league-roster-sync-job';

/** The provider's refusals a retry cannot fix, as the events sync has them. */
const PERMANENT_SOURCE_ERRORS = new Set(['PROVIDER_NOT_FOUND', 'SPORT_LEAGUE_NOT_FOUND', 'SPORT_LEAGUE_NOT_SYNCED', 'PROVIDER_LEAGUE_REFUSED', 'PROVIDER_LEAGUE_UNKNOWN']);

export interface LeagueRosterSyncOptions {
  sportLeagues: Pick<SportLeagueRepository, 'findById'>;
  seasons: Pick<SportLeagueSeasonRepository, 'findForSync'>;
  rosterSource: Pick<ProviderSeasonScheduleReader, 'listSeasonRoster'>;
  rosters: SportLeagueRosterRepository;
  findings: Pick<ProviderSyncFindingService, 'raise' | 'resolveOfLeague' | 'resolveOfSourceExceptValues' | 'raiseUnmappedParticipants' | 'playersHeldForMapping'>;
  /** Writes the job's run (#2617), and fails the run an earlier try of the job left IN_PROGRESS (#1828) before a retry runs again. */
  runLedger: Pick<ProviderSyncRunLedger, 'failInterruptedRunsOfJob' | 'startRunOfJob' | 'completeRun' | 'failRun'>;
  domainEvents: Pick<DomainEvents, 'collect'>;
  logger?: FastifyBaseLogger;
  now: Clock;
}

/** What one roster sync wrote, as its run's stats and the job's result keep them. */
export interface RosterSyncCounts {
  /** Players the feed listed. */
  listed: number;
  /** Players on the roster: a row of theirs written or seen. */
  rostered: number;
  /** New participants for players named for the first time. */
  playersCreated: number;
  /** Roster rows created, or pointed at a new team or position. */
  rowsChanged: number;
  /** Players left off: no eligible position of the league, or no team. */
  notEligible: number;
  /** Players left off: the feed lists them on several teams and states none as theirs now (#2777). */
  teamsUnstated: number;
  /** Players left off: no team of the league is mapped from their team's feed id. */
  teamUnmapped: number;
  /** Players left off: their team is mapped but has no row in the Season's team list. */
  teamNotInSeason: number;
  /** Players left off: new to the league, but a provider switch's re-map left them for a root admin to map (#2032). */
  heldForMapping: number;
}

/** Runs a sport league's roster sync job from its selected provider. */
export class LeagueRosterSync {
  private readonly now: Clock;

  constructor(private readonly options: LeagueRosterSyncOptions) {
    this.now = options.now;
  }

  /** The SYNC_LEAGUE_ROSTER job. */
  async run(payload: SyncLeagueRosterJobPayload, context: Pick<BackgroundJobContext, 'jobId' | 'attempt' | 'trigger'>): Promise<BackgroundJobOutcome> {
    if (context.attempt > 1) await this.options.runLedger.failInterruptedRunsOfJob(context.jobId);
    const sportLeague = await this.options.sportLeagues.findById(payload.sportLeagueId);
    if (!sportLeague) throw new PermanentBackgroundJobError(`Sport league ${payload.sportLeagueId} no longer exists`);
    const selected = syncProviderOf(sportLeague, ProviderSyncKind.ROSTER);
    if (selected === null) throw new PermanentBackgroundJobError(`No provider syncs ${sportLeague.name} any more`);
    const seasons = await this.options.seasons.findForSync(sportLeague.id, selected.id);
    const current = seasons.find((season) => season.id === sportLeague.currentSeasonId);

    const { run, startedAt } = await this.options.runLedger.startRunOfJob({
      providerCode: selected.providerCode,
      kind: ProviderSyncKind.ROSTER,
      trigger: context.trigger,
      sportLeagueId: sportLeague.id,
      sportEventId: null,
    }, { jobId: context.jobId, startedAt: this.now() });

    // Nothing works out a Season from the clock: with no current Season the provider has an id for, nothing is read.
    if (current === undefined || current.providerSeasonId === null) {
      await this.complete(run, startedAt, ProviderSyncRunOutcomeCode.NOTHING_MAPPED, emptyCounts());
      return { changedCount: 0, result: { syncRunId: run.id, ...emptyCounts() } };
    }

    let counts: RosterSyncCounts;
    try {
      const roster = await this.options.rosterSource.listSeasonRoster(sportLeague.id, current.providerSeasonId);
      counts = await this.writeRoster({ sportLeagueId: sportLeague.id, sportLeagueSeasonId: current.id, providerCode: selected.providerCode, providerSourceId: selected.providerId, sportLeagueProviderMappingId: selected.id }, roster);
    } catch (error) {
      await this.options.runLedger.failRun(run, startedAt, error, { stats: {}, ...(error instanceof ProviderSeasonScheduleError && { errorCode: error.code }) });
      this.options.logger?.error({
        action: 'ingestion.rosterSync.failed',
        data: { sportLeagueId: sportLeague.id, sportLeague: sportLeague.name, syncRunId: run.id, error: errorMessage(error) },
      }, 'A sport league\'s roster sync failed');
      if (error instanceof ProviderSeasonScheduleError && PERMANENT_SOURCE_ERRORS.has(error.code)) {
        throw new PermanentBackgroundJobError(`${error.code}: ${error.message}`, { cause: error });
      }
      throw error;
    }

    await this.complete(run, startedAt, null, counts);
    this.options.logger?.info({
      action: 'ingestion.rosterSync.completed',
      data: { sportLeagueId: sportLeague.id, sportLeague: sportLeague.name, sportLeagueSeasonId: current.id, syncRunId: run.id, ...counts },
    }, 'A sport league\'s roster sync finished');
    return { changedCount: counts.rowsChanged + counts.playersCreated, result: { syncRunId: run.id, sportLeagueSeasonId: current.id, ...counts } };
  }

  /** The roster's players on the Season's rows, in a fixed few reads and one write. */
  private async writeRoster(
    league: { sportLeagueId: string; sportLeagueSeasonId: string; providerCode: ProviderCode; providerSourceId: string; sportLeagueProviderMappingId: string },
    roster: readonly ProviderRosterPlayer[],
  ): Promise<RosterSyncCounts> {
    // A provider naming the same player twice is taken at its last word.
    const players = [...new Map(roster.map((player) => [player.externalId, player])).values()];
    const eligible = new Map((await this.options.rosters.findPositionCodes(league.sportLeagueProviderMappingId))
      .filter((code) => code.isFieldEligible)
      .map((code) => [code.providerCode, code.sportLeaguePositionId]));
    // A player the feed lists on several teams, stating none as theirs now, has no team to place
    // them on (#2777): left off, and named in a warning when their position can be picked.
    const teamsUnstated = players.filter((player) => player.teamsUnstated === true && player.positionCode !== null && eligible.has(player.positionCode));
    const placed = players.flatMap((player) => {
      const sportLeaguePositionId = player.positionCode === null ? undefined : eligible.get(player.positionCode);
      return sportLeaguePositionId === undefined || player.teamExternalId === null ? [] : [{ player, teamExternalId: player.teamExternalId, sportLeaguePositionId }];
    });
    const ids = await this.options.rosters.findRosterIds({
      sportLeagueId: league.sportLeagueId,
      sportLeagueSeasonId: league.sportLeagueSeasonId,
      providerCode: league.providerCode,
      teamExternalIds: [...new Set(placed.map((entry) => entry.teamExternalId))],
      playerExternalIds: placed.map((entry) => entry.player.externalId),
    });

    // A player a provider switch's re-map could not match waits for a root admin's "map to" (#2032):
    // a new participant for him now would make that a merge.
    const held = await this.options.findings.playersHeldForMapping({
      sportLeagueId: league.sportLeagueId,
      providerId: ids.providerId,
      providerValues: placed.flatMap((entry) => (ids.playerByExternalId.has(entry.player.externalId) ? [] : [entry.player.externalId])),
    });
    let heldForMapping = 0;
    /** Each unmapped team id with the feed's own name for the team, or null where it sent none (#2677). */
    const unmappedTeams = new Map<string, string | null>();
    const teamsNotInSeason = new Set<string>();
    let teamNotInSeason = 0;
    let teamUnmapped = 0;
    const newPlayers: Array<{ participantId: string; externalId: string; name: string }> = [];
    const renamedPlayers: Array<{ participantId: string; name: string }> = [];
    const newRows: RosterRowWrite[] = [];
    const movedRows: RosterRowWrite[] = [];
    const seenPlayerIds: string[] = [];
    for (const { player, teamExternalId, sportLeaguePositionId } of placed) {
      // The roster writes no team and no Season team row (#2337): a team id no team is mapped from
      // is unmapped, and a mapped team the Season does not list is raised on that team (#2422).
      const seasonTeamId = ids.seasonTeamIdByExternalId.get(teamExternalId);
      if (seasonTeamId === undefined) {
        const mappedTeamId = ids.participantIdByTeamExternalId.get(teamExternalId);
        if (mappedTeamId === undefined) {
          unmappedTeams.set(teamExternalId, player.teamName);
          teamUnmapped += 1;
        } else {
          teamsNotInSeason.add(mappedTeamId);
          teamNotInSeason += 1;
        }
        continue;
      }
      const known = ids.playerByExternalId.get(player.externalId);
      if (known === undefined && held.has(player.externalId)) {
        heldForMapping += 1;
        continue;
      }
      const participantId = known?.participantId ?? randomUUID();
      if (known === undefined) newPlayers.push({ participantId, externalId: player.externalId, name: player.name });
      // poolmaster-allow-name-match: a rename check of the player found by their feed id, not a lookup
      else if (known.name !== player.name) renamedPlayers.push({ participantId, name: player.name });
      const row = ids.rowByPlayerId.get(participantId);
      if (row === undefined) newRows.push({ participantId, seasonTeamId, sportLeaguePositionId });
      else if (row.seasonTeamId !== seasonTeamId || row.sportLeaguePositionId !== sportLeaguePositionId) {
        movedRows.push({ participantId, seasonTeamId, sportLeaguePositionId });
      }
      seenPlayerIds.push(participantId);
    }

    // The new players' mappings follow up as any new mapping does (#2069).
    const followUps = newPlayers.length === 0 ? null : await this.options.domainEvents.collect({
      type: DomainEventType.PARTICIPANT_PROVIDER_MAPPED,
      sportLeagueId: league.sportLeagueId,
      providerId: ids.providerId,
      externalIds: newPlayers.map((player) => player.externalId),
    });
    await this.options.rosters.applyRoster({
      sportLeagueId: league.sportLeagueId,
      sportLeagueSeasonId: league.sportLeagueSeasonId,
      providerId: ids.providerId,
      newPlayers,
      renamedPlayers,
      newRows,
      movedRows,
      seenPlayerIds,
      seenAt: this.now(),
      jobs: followUps?.jobs ?? [],
    });
    followUps?.queued();

    await this.options.findings.raiseUnmappedParticipants({
      sportLeagueId: league.sportLeagueId,
      providerSourceId: league.providerSourceId,
      participants: [...unmappedTeams].map(([externalId, name]) => ({ externalId, name })),
    });
    await this.options.findings.raise([...teamsNotInSeason].map((participantId) => ({
      kind: ProviderSyncFindingKind.ROSTER_TEAM_NOT_IN_SEASON,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: league.sportLeagueId,
      sportEventId: null,
      providerId: ids.providerId,
      providerValue: null,
      providerValueName: null,
      participantId,
    })));
    // A team the Season now lists, or the feed no longer names, has its warning resolved. This runs
    // only on a pass the feed answered: a failed read throws before the roster is written.
    await this.options.findings.resolveOfLeague({
      kind: ProviderSyncFindingKind.ROSTER_TEAM_NOT_IN_SEASON,
      sportLeagueId: league.sportLeagueId,
      exceptParticipantIds: [...teamsNotInSeason],
    });
    await this.options.findings.raise(teamsUnstated.map((player) => ({
      kind: ProviderSyncFindingKind.ROSTER_PLAYER_TEAMS_UNSTATED,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: league.sportLeagueId,
      sportEventId: null,
      providerId: ids.providerId,
      providerValue: player.externalId,
      providerValueName: player.name,
    })));
    // A player the feed now lists on one team, or no longer lists, has their warning resolved.
    await this.options.findings.resolveOfSourceExceptValues(league.providerSourceId, {
      kind: ProviderSyncFindingKind.ROSTER_PLAYER_TEAMS_UNSTATED,
      sportLeagueId: league.sportLeagueId,
      exceptProviderValues: teamsUnstated.map((player) => player.externalId),
    });
    return {
      listed: players.length,
      rostered: seenPlayerIds.length,
      playersCreated: newPlayers.length,
      rowsChanged: newRows.length + movedRows.length,
      notEligible: players.length - placed.length - teamsUnstated.length,
      teamsUnstated: teamsUnstated.length,
      teamUnmapped,
      teamNotInSeason,
      heldForMapping,
    };
  }

  private async complete(run: ProviderSyncRun, startedAt: Date, outcomeCode: ProviderSyncRunOutcomeCode | null, counts: RosterSyncCounts): Promise<void> {
    await this.options.runLedger.completeRun(run, startedAt, {
      outcomeCode,
      errorMessage: null,
      stats: { ...counts },
      changedCount: counts.rowsChanged + counts.playersCreated,
      errorCount: 0,
    });
  }
}

function emptyCounts(): RosterSyncCounts {
  return { listed: 0, rostered: 0, playersCreated: 0, rowsChanged: 0, notEligible: 0, teamsUnstated: 0, teamUnmapped: 0, teamNotInSeason: 0, heldForMapping: 0 };
}
