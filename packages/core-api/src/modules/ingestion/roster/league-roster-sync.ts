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
 * - the position is the league's position whose provider code is the feed's, pickable into a field
 *   or not (#3715): `isFieldEligible` decides only what a field offers, so a player no field picks
 *   is rostered, and his box score lines map. A code with no row is not one of the league's
 *   positions (the provider codes are inclusion only), and a player with none is left off the roster. A player on a team whose feed sends no position,
 *   or its own spelling of none (a code whose row STATES_NO_POSITION), raises one
 *   ROSTER_PLAYER_POSITION_UNSTATED warning (#2930), resolved by the first roster sync that gives
 *   them one or no longer lists them; a position is never guessed. A code no row names is unknown:
 *   the player is left off, and the code raises one POSITION_UNMAPPED warning (#3602), resolved by
 *   the first roster sync that finds it mapped or no longer sent.
 * A player the feed names for the first time becomes an individual participant of the league with
 * its mapping, unless a provider switch's re-map left him for a root admin to map (#2032): he is
 * left off until that finding is mapped, resolved or waived; one it names differently is renamed. A player the feed no longer lists keeps their
 * row and is never deleted: the row's `lastSeenAt` says when they were last listed.
 *
 * The job fetches, then writes (#3005): the provider is read with no unit of work open, and the
 * roster's rows, their findings and the run's COMPLETED are one unit of work with the job's
 * outcome, in which the players' row locks are held (#3285), never across the read.
 *
 * Each try records one ROSTER sync run, COMPLETED with what it wrote, COMPLETED_WITH_ITEM_ERRORS when
 * a player could not be read and the rest were written (#4494), or FAILED with why. A league
 * the provider's plan refuses, or one no longer synced, fails the job at once; anything else is
 * tried again by the runner.
 */

import { participantNamesChangedOf } from '../../participants/participant-names-changed';
import { randomUUID } from 'node:crypto';
import type { Clock } from '../../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type { AdminOverrideRepository, ApiErrorDefinitionReader, BracketSeatRepository, ProviderDefinitionMappingRepository, ProviderSyncRunOfJob, SportLeagueParticipantRepository, RosterRowWrite, SportLeagueRosterRepository, SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import { ParticipantOverrides, participantFactsToWrite } from '../../participants/participant-fact-overrides';
import {
  syncProviderOf,
  PositionProviderCodeMeaning,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  ProviderSyncKind,
  ProviderSyncRunOutcomeCode,
  SyncWriteDisposition,
  SyncWriteSubject,
  type ItemCounts,
  type ProviderCode,
} from '@poolmaster/shared/domain';
import { errorMessage } from '../../../core/error-message';
import { PermanentBackgroundJobError, type BackgroundJobContext, type JobWrite } from '../../background-jobs/background-job-runner';
import type { DomainEvents } from '../../domain-events/domain-events';
import { DomainEventType } from '../../domain-events/domain-event';
import { type ProviderSeasonScheduleReader } from '../../events/provider-season-schedule-reader';
import type { ChampionshipYearFrozenRead } from '../../championship/year-open';
import type { ProviderRosterPlayer } from '../core/provider-interface';
import type { ProviderSyncFindingService } from '../findings/provider-sync-finding-service';
import type { FetchingJobRunMarks, ProviderSyncRunLedger } from '../persistence/provider-sync-run-ledger';
import { emptySyncWriteDiagnostics, summarizeSyncWriteRows, syncChangedRows, type FeedRows, type SyncWriteDetailRow, type SyncWriteDiagnostics } from '../core/sync-write-diagnostics';
import type { SyncLeagueRosterJobPayload } from './league-roster-sync-job';
import type { SportLeagueSyncReads } from '../../sport-catalog/sport-league-sync-reader';
import { isCodedError } from '@poolmaster/shared/domain';

export interface LeagueRosterSyncOptions {
  /** Whether the roster read's refusal is tried again: its code's `retryable` (#4434). */
  errorDefinitions: Pick<ApiErrorDefinitionReader, 'definitionOf'>;
  sportLeagues: Pick<SportLeagueSyncReads, 'findSyncProvidersOf' | 'findOurKeysProviderIds'>;
  seasons: Pick<SportLeagueSeasonRepository, 'findSeasonForSync'>;
  rosterSource: Pick<ProviderSeasonScheduleReader, 'listSeasonRoster'>;
  rosters: Pick<SportLeagueRosterRepository, 'findRosterIds' | 'applyRoster'>;
  /** The teams' rows in the Season's team list, which a roster row names. */
  seasonTeams: Pick<BracketSeatRepository, 'findSeasonTeamIdsOf'>;
  /** What the feed's position codes mean for the league. */
  positionCodes: Pick<ProviderDefinitionMappingRepository, 'findPositionCodes'>;
  /** Whether the current Season's championship year takes no change any more (#4017), read in the write's unit. */
  years: ChampionshipYearFrozenRead;
  /** The listed players' own facts, read under their rows' lock with their standing overrides (#3285). */
  participants: Pick<SportLeagueParticipantRepository, 'findByIds'>;
  adminOverrides: Pick<AdminOverrideRepository, 'standingOverridesToWrite'>;
  findings: Pick<ProviderSyncFindingService, 'raise' | 'resolveOfLeague' | 'resolveOfProviderExceptValues' | 'raiseUnmappedParticipants' | 'playersHeldForMapping' | 'raiseOverrideFlags' | 'resolveOfClosedOverrides'>;
  /** Starts the job's run and fails it (#2617, #1828): the run's own marks, each committed at once, apart from the job's writes. */
  runMarks: Pick<FetchingJobRunMarks, 'start'>;
  /** Completes the run, in the job's unit of work. */
  runLedger: Pick<ProviderSyncRunLedger, 'completeRun'>;
  domainEvents: Pick<DomainEvents, 'collectAll'>;
  logger?: FastifyBaseLogger;
  now: Clock;
}

/**
 * What one roster sync read and left out, as its run's stats and the job's result keep them; what
 * it wrote is its rows (`RosterSyncWrite`).
 */
export interface RosterSyncCounts {
  /** Players the feed listed, each read whole. */
  listed: number;
  /** Players on the roster: a row of theirs written or seen. */
  rostered: number;
  /** Players left off: no position of the league, or no team. */
  notPlaced: number;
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

  /**
   * The SYNC_LEAGUE_ROSTER job's fetch (#3005): starts its run and reads the Season's roster from
   * the provider, writing none of the job's rows. The write it answers is the roster's rows, their
   * findings and the run's COMPLETED, in the job's unit of work with its outcome.
   */
  async fetch(payload: SyncLeagueRosterJobPayload, context: Pick<BackgroundJobContext, 'jobId' | 'attempt' | 'trigger'>): Promise<JobWrite> {
    const sportLeague = await this.options.sportLeagues.findSyncProvidersOf(payload.sportLeagueId);
    if (!sportLeague) throw new PermanentBackgroundJobError(`Sport league ${payload.sportLeagueId} no longer exists`);
    const selected = syncProviderOf(sportLeague, ProviderSyncKind.ROSTER);
    if (selected === null) throw new PermanentBackgroundJobError(`No provider syncs ${sportLeague.name} any more`);
    const current = sportLeague.currentSeasonId === null
      ? null
      : await this.options.seasons.findSeasonForSync({ sportLeagueId: sportLeague.id, sportLeagueSeasonId: sportLeague.currentSeasonId }, selected.id);

    const marked = await this.options.runMarks.start({
      providerCode: selected.providerCode,
      kind: ProviderSyncKind.ROSTER,
      trigger: context.trigger,
      sportLeagueId: sportLeague.id,
      sportEventId: null,
    }, context);
    const { run, startedAt } = marked;
    const failed = async (error: unknown): Promise<void> => {
      await marked.fail(error, { stats: {}, ...(isCodedError(error) && { errorCode: error.code }) });
      this.options.logger?.error({
        action: 'ingestion.rosterSync.failed',
        data: { sportLeagueId: sportLeague.id, sportLeague: sportLeague.name, syncRunId: run.id, error: errorMessage(error) },
      }, 'A sport league\'s roster sync failed');
    };

    // Nothing works out a Season from the clock: with no current Season the provider has an id for, nothing is read.
    if (current === null || current.providerSeasonId === null) {
      return async () => {
        await this.complete(run, startedAt, ProviderSyncRunOutcomeCode.NOTHING_MAPPED, { counts: emptyCounts(), writeDiagnostics: emptySyncWriteDiagnostics() });
        return { changedCount: 0, result: { syncRunId: run.id, ...emptyCounts() } };
      };
    }

    let roster: FeedRows<ProviderRosterPlayer>;
    try {
      roster = await this.options.rosterSource.listSeasonRoster(sportLeague.id, current.providerSeasonId);
    } catch (error) {
      await failed(error);
      if (isCodedError(error) && !this.options.errorDefinitions.definitionOf(error.code).retryable) {
        throw new PermanentBackgroundJobError(`${error.code}: ${error.message}`, { cause: error });
      }
      throw error;
    }
    // The write is handed the provider's roster and ids: every row of ours it decides on it reads itself.
    const league = { sportLeagueId: sportLeague.id, sportLeagueSeasonId: current.id, providerCode: selected.providerCode, providerRowId: selected.providerRowId, sportLeagueProviderMappingId: selected.id };
    return async () => {
      let written: RosterSyncWrite;
      let feedRows: ItemCounts;
      try {
        written = await this.writeRoster(league, roster);
        feedRows = await this.complete(run, startedAt, null, written);
      } catch (error) {
        // Marked once the job's unit of work has rolled back: the run was started before it, and still stands.
        await failed(error);
        throw error;
      }
      const { counts, writeDiagnostics } = written;
      this.options.logger?.info({
        action: 'ingestion.rosterSync.completed',
        data: { sportLeagueId: sportLeague.id, sportLeague: sportLeague.name, sportLeagueSeasonId: current.id, syncRunId: run.id, ...counts, written: writeDiagnostics.summary },
      }, 'A sport league\'s roster sync finished');
      return { feedRows, changedCount: syncChangedRows(writeDiagnostics), result: { syncRunId: run.id, sportLeagueSeasonId: current.id, ...counts, written: writeDiagnostics.summary } };
    };
  }

  /**
   * The roster's players on the Season's rows, in a fixed few reads and one write, with a change row
   * for each player read (#3283): their participant created or renamed, their roster row created,
   * moved or seen unchanged, or NOT_MATCHED where nothing of ours holds the player or their team.
   * A Season whose championship year is closing or settled has none written (#4017): each player is a
   * YEAR_CLOSED row.
   *
   * A player the provider sent that could not be read (`failedRows`, #4494) is a FAILED row beside the
   * rest. The roster is then not known whole, so no warning is resolved because its player, team or
   * code is not among the rows that read (`resolvesByAbsence`); a roster with no row that read
   * writes nothing.
   */
  private async writeRoster(
    league: { sportLeagueId: string; sportLeagueSeasonId: string; providerCode: ProviderCode; providerRowId: string; sportLeagueProviderMappingId: string },
    { rows: roster, failedRows }: FeedRows<ProviderRosterPlayer>,
  ): Promise<RosterSyncWrite> {
    const provider = { id: league.providerRowId, code: league.providerCode };
    // A provider naming the same player twice is taken at its last word.
    const players = [...new Map(roster.map((player) => [player.externalId, player])).values()];
    if (await this.options.years.isFrozen({ sportLeagueSeasonId: league.sportLeagueSeasonId })) {
      return {
        counts: { ...emptyCounts(), listed: players.length },
        writeDiagnostics: summarizeSyncWriteRows([...players.map((player): SyncWriteDetailRow => ({
          entityType: SyncWriteSubject.SPORT_LEAGUE_SEASON_TEAM_ROSTER_PLAYER, disposition: SyncWriteDisposition.YEAR_CLOSED, providerCode: league.providerCode, externalId: player.externalId, name: player.name,
        })), ...failedRows]),
      };
    }
    const resolvesByAbsence = failedRows.length === 0;
    if (players.length === 0 && !resolvesByAbsence) return { counts: emptyCounts(), writeDiagnostics: summarizeSyncWriteRows(failedRows) };
    // What each of the feed's position codes means for the league (#3602): a position, pickable or
    // not, or the feed's spelling of none. A code with no row is unknown, and named in a warning.
    const codes = new Map((await this.options.positionCodes.findPositionCodes(league.sportLeagueProviderMappingId)).map((code) => [code.providerCode, code]));
    // Each code naming a position, pickable into a field or not (#3715): whether a player exists and
    // whether a field may pick him are two facts, so a player no field picks is still rostered, and
    // his box score lines map. `isFieldEligible` decides only what a field offers.
    const positioned = new Map([...codes.values()].flatMap((code) => (
      code.meaning === PositionProviderCodeMeaning.NAMES_POSITION ? [[code.providerCode, code.sportLeaguePositionId] as const] : []
    )));
    /** The player's position code, or null where the feed sends none or its own spelling of none. */
    const statedCode = (player: ProviderRosterPlayer): string | null => (
      player.positionCode === null || codes.get(player.positionCode)?.meaning === PositionProviderCodeMeaning.STATES_NO_POSITION ? null : player.positionCode
    );
    /** Each code no row names, with the first player the feed sent with it. */
    const unmappedCodes = new Map<string, string>();
    for (const player of players) {
      if (player.positionCode !== null && !codes.has(player.positionCode) && !unmappedCodes.has(player.positionCode)) unmappedCodes.set(player.positionCode, player.name);
    }
    // A player the feed lists on several teams, stating none as theirs now, has no team to place
    // them on (#2777): left off, and named in a warning when their code names a position.
    const teamsUnstated = players.filter((player) => player.teamsUnstated === true && player.positionCode !== null && positioned.has(player.positionCode));
    // A player on a team whose feed sends no position (#2930) is left off, never given a guessed
    // one, and named in a warning.
    const positionUnstated = players.filter((player) => statedCode(player) === null && player.teamExternalId !== null);
    const placed = players.flatMap((player) => {
      const sportLeaguePositionId = player.positionCode === null ? undefined : positioned.get(player.positionCode);
      return sportLeaguePositionId === undefined || player.teamExternalId === null ? [] : [{ player, teamExternalId: player.teamExternalId, sportLeaguePositionId }];
    });
    const ids = await this.options.rosters.findRosterIds({
      sportLeagueId: league.sportLeagueId,
      sportLeagueSeasonId: league.sportLeagueSeasonId,
      providerId: league.providerRowId,
      teamExternalIds: [...new Set(placed.map((entry) => entry.teamExternalId))],
      playerExternalIds: placed.map((entry) => entry.player.externalId),
    });
    const seasonTeamIds = await this.options.seasonTeams.findSeasonTeamIdsOf(league.sportLeagueSeasonId, [...new Set(ids.participantIdByTeamExternalId.values())]);

    // A player a provider switch's re-map could not match waits for a root admin's "map to" (#2032):
    // a new participant for him now would make that a merge.
    const held = await this.options.findings.playersHeldForMapping({
      sportLeagueId: league.sportLeagueId,
      provider,
      providerValues: placed.flatMap((entry) => (ids.playerIdByExternalId.has(entry.player.externalId) ? [] : [entry.player.externalId])),
    });
    // The listed players we already hold, their rows locked, then their names and the standing
    // overrides of their own facts read under that lock (#3285): a root admin's correction of a
    // player's name is decided against, never written over.
    const knownIds = [...new Set(placed.flatMap((entry) => {
      const known = ids.playerIdByExternalId.get(entry.player.externalId);
      return known === undefined ? [] : [known];
    }))];
    const { standing, current } = await participantFactsToWrite({ adminOverrides: this.options.adminOverrides, participants: this.options.participants }, knownIds);
    const overrides = new ParticipantOverrides(standing, league.providerCode);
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
    const rows: SyncWriteDetailRow[] = [];
    const providerRow = (player: ProviderRosterPlayer) => ({ providerCode: league.providerCode, externalId: player.externalId, name: player.name });
    // A player whose team, or who, nothing of ours holds: the provider's row, left out.
    const notMatched = (player: ProviderRosterPlayer) => rows.push({ entityType: SyncWriteSubject.SPORT_LEAGUE_SEASON_TEAM_ROSTER_PLAYER, disposition: SyncWriteDisposition.NOT_MATCHED, ...providerRow(player) });
    for (const { player, teamExternalId, sportLeaguePositionId } of placed) {
      // The roster writes no team and no Season team row (#2337): a team id no team is mapped from
      // is unmapped, and a mapped team the Season does not list is raised on that team (#2422).
      const mappedTeamId = ids.participantIdByTeamExternalId.get(teamExternalId);
      const seasonTeamId = mappedTeamId === undefined ? undefined : seasonTeamIds.get(mappedTeamId);
      if (seasonTeamId === undefined) {
        if (mappedTeamId === undefined) {
          unmappedTeams.set(teamExternalId, player.teamName);
          teamUnmapped += 1;
          notMatched(player);
        } else {
          teamsNotInSeason.add(mappedTeamId);
          teamNotInSeason += 1;
        }
        continue;
      }
      const known = ids.playerIdByExternalId.get(player.externalId);
      if (known === undefined && held.has(player.externalId)) {
        heldForMapping += 1;
        notMatched(player);
        continue;
      }
      const participantId = known ?? randomUUID();
      const participantRow = { entityType: SyncWriteSubject.SPORT_LEAGUE_PARTICIPANT, internalId: participantId, ...providerRow(player) };
      if (known === undefined) {
        newPlayers.push({ participantId, externalId: player.externalId, name: player.name });
        rows.push({ ...participantRow, disposition: SyncWriteDisposition.CREATED, after: { name: player.name } });
      } else {
        // The roster states a player's name alone: their first and last names stay as their row holds them.
        const held = current.get(participantId);
        const renamed = held === undefined ? {} : overrides.valuesOf(held, { name: { name: player.name, firstName: held.firstName ?? null, lastName: held.lastName ?? null }, nationality: null, status: null }, player.externalId);
        if (held !== undefined && renamed.name !== undefined) {
          renamedPlayers.push({ participantId, name: renamed.name });
          rows.push({ ...participantRow, disposition: SyncWriteDisposition.UPDATED, before: { name: held.name }, after: { name: renamed.name } });
        }
      }
      const row = ids.rowByPlayerId.get(participantId);
      const rosterRow = { entityType: SyncWriteSubject.SPORT_LEAGUE_SEASON_TEAM_ROSTER_PLAYER, internalId: participantId, ...providerRow(player), after: { seasonTeamId, sportLeaguePositionId } };
      if (row === undefined) {
        newRows.push({ participantId, seasonTeamId, sportLeaguePositionId });
        rows.push({ ...rosterRow, disposition: SyncWriteDisposition.CREATED });
      } else if (row.seasonTeamId !== seasonTeamId || row.sportLeaguePositionId !== sportLeaguePositionId) {
        movedRows.push({ participantId, seasonTeamId, sportLeaguePositionId });
        rows.push({ ...rosterRow, disposition: SyncWriteDisposition.UPDATED, before: { seasonTeamId: row.seasonTeamId, sportLeaguePositionId: row.sportLeaguePositionId } });
      } else {
        rows.push({ ...rosterRow, disposition: SyncWriteDisposition.UNCHANGED });
      }
      seenPlayerIds.push(participantId);
    }

    // The new players' mappings follow up as any new mapping does (#2069).
    // ...and the renamed players' boards are computed again (#3910).
    const namesChanged = participantNamesChangedOf(renamedPlayers.map(({ participantId, name }) => ({ participantId, values: { name } })));
    const followUpEvents = [
      ...(newPlayers.length === 0 ? [] : [{
        type: DomainEventType.PARTICIPANT_PROVIDER_MAPPED,
        sportLeagueId: league.sportLeagueId,
        provider,
        externalIds: newPlayers.map((player) => player.externalId),
      } as const]),
      ...(namesChanged === null ? [] : [namesChanged]),
    ];
    const followUps = followUpEvents.length === 0 ? null : await this.options.domainEvents.collectAll(followUpEvents);
    await this.options.rosters.applyRoster({
      sportLeagueId: league.sportLeagueId,
      sportLeagueSeasonId: league.sportLeagueSeasonId,
      providerId: league.providerRowId,
      // A new player gets their own id at every other provider naming our keys the league reads.
      ourKeysProviderIds: newPlayers.length === 0 ? [] : await this.options.sportLeagues.findOurKeysProviderIds(league.sportLeagueId),
      newPlayers,
      renamedPlayers,
      newRows,
      movedRows,
      seenPlayerIds,
      seenAt: this.now(),
      jobs: followUps?.jobs ?? [],
      enterableFacts: { source: { kind: 'FEED', providerCode: league.providerCode }, at: this.now(), overrideEffects: overrides.effects },
    });
    followUps?.queued();
    // What the names did to the overrides they met (#3285): flagged, or their findings resolved.
    rows.push(...overrides.rows);
    await this.options.findings.raiseOverrideFlags({ sportLeagueId: league.sportLeagueId, sportEventId: null, flags: overrides.flags });
    await this.options.findings.resolveOfClosedOverrides(overrides.closedOverrideIds());

    await this.options.findings.raiseUnmappedParticipants({
      sportLeagueId: league.sportLeagueId,
      provider,
      participants: [...unmappedTeams].map(([externalId, name]) => ({ externalId, name })),
    });
    await this.options.findings.raise([...teamsNotInSeason].map((participantId) => ({
      kind: ProviderSyncFindingKind.ROSTER_TEAM_NOT_IN_SEASON,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: league.sportLeagueId,
      sportEventId: null,
      providerId: league.providerRowId,
      providerValue: null,
      providerValueName: null,
      participantId,
    })));
    // A team the Season now lists, or the feed no longer names, has its warning resolved. This runs
    // only on a pass the feed answered: a failed read throws before the roster is written.
    if (resolvesByAbsence) await this.options.findings.resolveOfLeague({
      kind: ProviderSyncFindingKind.ROSTER_TEAM_NOT_IN_SEASON,
      sportLeagueId: league.sportLeagueId,
      exceptParticipantIds: [...teamsNotInSeason],
    });
    await this.options.findings.raise(teamsUnstated.map((player) => ({
      kind: ProviderSyncFindingKind.ROSTER_PLAYER_TEAMS_UNSTATED,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: league.sportLeagueId,
      sportEventId: null,
      providerId: league.providerRowId,
      providerValue: player.externalId,
      providerValueName: player.name,
    })));
    // A player the feed now lists on one team, or no longer lists, has their warning resolved.
    if (resolvesByAbsence) await this.options.findings.resolveOfProviderExceptValues(provider, {
      kind: ProviderSyncFindingKind.ROSTER_PLAYER_TEAMS_UNSTATED,
      sportLeagueId: league.sportLeagueId,
      exceptProviderValues: teamsUnstated.map((player) => player.externalId),
    });
    await this.options.findings.raise(positionUnstated.map((player) => ({
      kind: ProviderSyncFindingKind.ROSTER_PLAYER_POSITION_UNSTATED,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: league.sportLeagueId,
      sportEventId: null,
      providerId: league.providerRowId,
      providerValue: player.externalId,
      providerValueName: player.name,
    })));
    // A player the feed now gives a position, or no longer lists, has their warning resolved.
    if (resolvesByAbsence) await this.options.findings.resolveOfProviderExceptValues(provider, {
      kind: ProviderSyncFindingKind.ROSTER_PLAYER_POSITION_UNSTATED,
      sportLeagueId: league.sportLeagueId,
      exceptProviderValues: positionUnstated.map((player) => player.externalId),
    });
    await this.options.findings.raise([...unmappedCodes].map(([code, firstPlayerName]) => ({
      kind: ProviderSyncFindingKind.POSITION_UNMAPPED,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: league.sportLeagueId,
      sportEventId: null,
      providerId: league.providerRowId,
      providerValue: code,
      providerValueName: firstPlayerName,
    })));
    // A code now mapped, or no longer sent, has its warning resolved: only on a whole roster the
    // feed answered, since a failed read throws before the roster is written.
    if (resolvesByAbsence) await this.options.findings.resolveOfProviderExceptValues(provider, {
      kind: ProviderSyncFindingKind.POSITION_UNMAPPED,
      sportLeagueId: league.sportLeagueId,
      exceptProviderValues: [...unmappedCodes.keys()],
    });
    return {
      counts: {
        listed: players.length,
        rostered: seenPlayerIds.length,
        notPlaced: players.length - placed.length - teamsUnstated.length,
        teamsUnstated: teamsUnstated.length,
        teamUnmapped,
        teamNotInSeason,
        heldForMapping,
      },
      writeDiagnostics: summarizeSyncWriteRows([...rows, ...failedRows]),
    };
  }

  private async complete(run: ProviderSyncRunOfJob, startedAt: Date, outcomeCode: ProviderSyncRunOutcomeCode | null, written: RosterSyncWrite): Promise<ItemCounts> {
    return this.options.runLedger.completeRun(run, startedAt, { outcomeCode, stats: { ...written.counts }, writeDiagnostics: written.writeDiagnostics, usedRows: written.counts.listed });
  }
}

/** What one roster sync did: its counts, and a change row for each player it read (#3283). */
interface RosterSyncWrite {
  counts: RosterSyncCounts;
  writeDiagnostics: SyncWriteDiagnostics;
}

function emptyCounts(): RosterSyncCounts {
  return { listed: 0, rostered: 0, notPlaced: 0, teamsUnstated: 0, teamUnmapped: 0, teamNotInSeason: 0, heldForMapping: 0 };
}
