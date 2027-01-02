import { expect } from '@jest/globals';
import { apiErrorDefinitions } from '../../support/api-error-definitions';
import { randomUUID } from 'node:crypto';
import type { RosterIds, RosterPositionCode, RosterWrite, SportLeagueRosterRepository, SyncableSportLeagueSeason } from '@poolmaster/shared/db';
import { SyncRowFailureReason,
  CodedError,
  type BackgroundJobOutcome,
  JobTrigger,
  PositionProviderCodeMeaning,
  ProviderCode,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  ProviderSyncKind,
  ProviderSyncRunOutcomeCode,
  ProviderSyncRunStatus,
  providerRowOf,
  SyncWriteDisposition,
  SyncWriteSubject,
  type ProviderRowRef,
} from '@poolmaster/shared/domain';
import { PermanentBackgroundJobError } from '../../../packages/core-api/src/modules/background-jobs/background-job-runner';
import type { ProviderRosterPlayer } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { LeagueRosterSync } from '../../../packages/core-api/src/modules/ingestion/roster/league-roster-sync';
import { FetchingJobRunMarks, ProviderSyncRunLedger } from '../../../packages/core-api/src/modules/ingestion/persistence/provider-sync-run-ledger';
import { buildParticipant, buildProviderMapping, buildSportLeague } from '../../factories';
import { fetchThenWrite } from '../../support/fetch-then-write';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import { inMemorySyncRuns } from '../../support/in-memory-sync-runs';
import { mockFn } from '../../support/mock-fn';
import { type ProviderSyncFindingService } from '../../../packages/core-api/src/modules/ingestion/findings/provider-sync-finding-service';
import { syncedBy, eventsMappingOf } from '../../support/selected-mapping';
import { FROZEN_CHAMPIONSHIP_YEARS, OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';
import type { WholeSportLeague } from '../../support/sport-league-reads';
import { syncWriteDispositionDefinitions } from '../../../packages/core-api/src/composition/definitions';
import { allRead } from '../../support/feed-rows';
import type { FailedSyncRow } from '../../../packages/core-api/src/modules/ingestion/core/sync-write-diagnostics';

// A sport league's roster sync (#2025): which players its current Season's roster rows name, with
// their team and position, read by the Season's provider id. That the rows land, one per Season and
// player, with their composite keys, is the repository's, proved against Postgres in
// roster-sync.integration.ts.

const NOW = new Date('2027-06-15T12:00:00Z');
const KC = 'team-kc';
const QB = 'position-qb';
const K = 'position-k';

function season(overrides: Partial<SyncableSportLeagueSeason> = {}): SyncableSportLeagueSeason {
  return {
    id: randomUUID(),
    sportLeagueId: 'league',
    name: '2026',
    championshipYear: 2027,
    startsAt: new Date('2026-09-01T00:00:00Z'),
    endsAt: new Date('2027-02-28T00:00:00Z'),
    providerSeasonId: '2026',
    ...overrides,
  };
}

function player(externalId: string, overrides: Partial<ProviderRosterPlayer> = {}): ProviderRosterPlayer {
  return { externalId, name: `Player ${externalId}`, teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'QB', ...overrides };
}

/** The Provider row the league's events mapping joins: what its roster findings and mappings name (#3421). */
function providerRowOfLeague(league: WholeSportLeague): ProviderRowRef {
  const mapping = eventsMappingOf(league);
  if (mapping === null) throw new Error(`${league.name} has no events mapping`);
  return providerRowOf(mapping);
}

const POSITION_CODES: RosterPositionCode[] = [
  { providerCode: 'QB', meaning: PositionProviderCodeMeaning.NAMES_POSITION, sportLeaguePositionId: QB },
  { providerCode: 'K', meaning: PositionProviderCodeMeaning.NAMES_POSITION, sportLeaguePositionId: K },
  { providerCode: 'NA', meaning: PositionProviderCodeMeaning.STATES_NO_POSITION },
];

function build(options: {
  roster?: ProviderRosterPlayer[];
  seasons?: SyncableSportLeagueSeason[];
  current?: 'first' | 'none';
  ids?: Partial<RosterIds>;
  /** What the known players' rows call them, by participant id. */
  names?: Readonly<Record<string, string>>;
  /** The Season team of each team participant the Season lists; the Chiefs' alone by default. */
  seasonTeams?: ReadonlyMap<string, string>;
  listSeasonRoster?: jest.Mock;
  heldForMapping?: string[];
  years?: typeof OPEN_CHAMPIONSHIP_YEARS;
}) {
  const seasons = options.seasons ?? [season()];
  const league = buildSportLeague({
    id: randomUUID(),
    name: 'NFL',
    currentSeasonId: options.current === 'none' ? null : seasons[0].id,
    syncProviders: syncedBy(buildProviderMapping({ id: randomUUID(), providerLeagueCode: 'nfl', providerRowId: 'provider-row' })),
  });
  const writes: RosterWrite[] = [];
  const rosters: SportLeagueRosterRepository = {
    findFieldPlayersOfSeasonTeams: jest.fn(async () => { throw new Error('The roster sync reads no event\'s players.'); }),
    findRowsOfSeason: jest.fn(async () => { throw new Error('The roster sync reads no whole Season.'); }),
    findPositionIds: jest.fn(async () => { throw new Error('The roster sync reads positions with its rows.'); }),
    findRosterIds: jest.fn(async () => ({
      participantIdByTeamExternalId: new Map([['17', 'participant-kc']]),
      playerIdByExternalId: new Map(),
      rowByPlayerId: new Map(),
      ...options.ids,
    })),
    applyRoster: jest.fn(async (write: RosterWrite) => { writes.push(write); }),
  };
  const findSeasonTeamIdsOf = jest.fn(async (_sportLeagueSeasonId: string, participantIds: readonly string[]) => new Map([...(options.seasonTeams ?? new Map([['participant-kc', KC]]))].filter(([participantId]) => participantIds.includes(participantId))));
  const findOurKeysProviderIds = jest.fn(async () => ['our-keys-provider']);
  const listSeasonRoster = options.listSeasonRoster ?? jest.fn(async () => allRead(options.roster ?? []));
  const findings = {
    raiseUnmappedParticipants: jest.fn(async (..._input: unknown[]) => undefined),
    raise: jest.fn(async (..._input: unknown[]) => undefined),
    raiseOverrideFlags: jest.fn(async (..._input: unknown[]) => undefined),
    resolveOfClosedOverrides: jest.fn(async (..._input: unknown[]) => 0),
    resolveOfLeague: jest.fn(async (..._input: unknown[]) => 0),
    resolveOfProviderExceptValues: jest.fn(async (..._input: unknown[]) => 0),
    checkRunOutcome: mockFn<ProviderSyncFindingService['checkRunOutcome']>(async () => undefined),
    playersHeldForMapping: jest.fn(async (input: { sportLeagueId: string; provider: ProviderRowRef; providerValues: readonly string[] }) => new Set(input.providerValues.filter((value) => (options.heldForMapping ?? []).includes(value)))),
  };
  const syncRuns = inMemorySyncRuns();
  const collectAll = jest.fn(async (..._input: unknown[]) => ({ jobs: [], queued: jest.fn() }));
  const runLedger = new ProviderSyncRunLedger(syncRuns, syncWriteDispositionDefinitions, () => NOW, undefined, { ...findings, checkEvent: jest.fn(async () => undefined) });
  const sync = new LeagueRosterSync({
    errorDefinitions: apiErrorDefinitions,
    years: options.years ?? OPEN_CHAMPIONSHIP_YEARS,
    sportLeagues: { findSyncProvidersOf: jest.fn(async () => league), findOurKeysProviderIds },
    seasons: { findSeasonForSync: jest.fn(async (at: { sportLeagueSeasonId: string }) => seasons.find((each) => each.id === at.sportLeagueSeasonId) ?? null) },
    rosterSource: { listSeasonRoster },
    rosters,
    seasonTeams: { findSeasonTeamIdsOf },
    positionCodes: { findPositionCodes: jest.fn(async () => POSITION_CODES) },
    // The players the roster already holds, as their rows hold them; no root admin's override stands on any.
    participants: { findByIds: jest.fn(async (participantIds: readonly string[]) => participantIds.map((id) => buildParticipant({ id, name: options.names?.[id] ?? id }))) },
    adminOverrides: { standingOverridesToWrite: jest.fn(async () => []) },
    findings,
    runMarks: new FetchingJobRunMarks(runLedger, passThroughUnitOfWork),
    runLedger,
    domainEvents: { collectAll },
    now: () => NOW,
  });
  const run = (context: { jobId?: string; attempt?: number } = {}) => fetchThenWrite(sync.fetch({ sportLeagueId: league.id }, { jobId: context.jobId ?? randomUUID(), attempt: context.attempt ?? 1, trigger: JobTrigger.SCHEDULE })) as Promise<BackgroundJobOutcome>;
  return { run, findOurKeysProviderIds, league, seasons, writes, rosters, listSeasonRoster, findings, syncRuns, collectAll };
}

/** A player the provider sent that could not be read. */
const UNREAD_PLAYER: FailedSyncRow = { entityType: SyncWriteSubject.SPORT_LEAGUE_SEASON_TEAM_ROSTER_PLAYER, disposition: SyncWriteDisposition.FAILED, failureReason: SyncRowFailureReason.UNREADABLE, error: 'a player has no name', providerCode: ProviderCode.BALLDONTLIE, externalId: '48' };

describe('LeagueRosterSync', () => {
  it('on a retry, fails the run an earlier try left IN_PROGRESS as interrupted before recording its own (#1828)', async () => {
    const { run, league, syncRuns, findings } = build({ roster: [player('33')] });
    const jobId = randomUUID();
    const stale = await syncRuns.create({
      providerCode: ProviderCode.BALLDONTLIE, kind: ProviderSyncKind.ROSTER, trigger: JobTrigger.SCHEDULE,
      sportLeagueId: league.id, sportEventId: null, backgroundJobId: jobId, status: ProviderSyncRunStatus.IN_PROGRESS,
      startedAt: NOW, completedAt: null, outcomeCode: null, errorMessage: null, stats: {}, changedCount: null, errorCount: 0,
    });

    await run({ jobId, attempt: 2 });

    expect(syncRuns.rows.map((row) => [row.id === stale.id, row.status, row.outcomeCode])).toEqual([
      [true, ProviderSyncRunStatus.FAILED, ProviderSyncRunOutcomeCode.INTERRUPTED],
      [false, ProviderSyncRunStatus.COMPLETED, null],
    ]);
    expect(findings.checkRunOutcome.mock.calls.map(([checked, outcome]) => [checked.id === stale.id, outcome])).toEqual([
      [true, ProviderSyncRunStatus.FAILED],
      [false, ProviderSyncRunStatus.COMPLETED],
    ]);
  });

  it('on a first try, leaves a run already IN_PROGRESS under its job alone', async () => {
    const { run, league, syncRuns } = build({ roster: [player('33')] });
    const jobId = randomUUID();
    await syncRuns.create({
      providerCode: ProviderCode.BALLDONTLIE, kind: ProviderSyncKind.ROSTER, trigger: JobTrigger.SCHEDULE,
      sportLeagueId: league.id, sportEventId: null, backgroundJobId: jobId, status: ProviderSyncRunStatus.IN_PROGRESS,
      startedAt: NOW, completedAt: null, outcomeCode: null, errorMessage: null, stats: {}, changedCount: null, errorCount: 0,
    });

    await run({ jobId, attempt: 1 });

    expect(syncRuns.rows[0].status).toBe(ProviderSyncRunStatus.IN_PROGRESS);
  });

  it('reads the roster of the league\'s current Season by the provider\'s id for it, not a season worked out from the clock', async () => {
    const later = season({ name: '2027', providerSeasonId: '2027' });
    const current = season({ providerSeasonId: '2026' });
    const { run, listSeasonRoster, league } = build({ seasons: [current, later] });

    await run();

    expect(listSeasonRoster).toHaveBeenCalledWith(league.id, '2026');
  });

  it('writes a row naming each player\'s team and eligible position, and a new participant for a player named for the first time, each a CREATED change row of the run (#3283)', async () => {
    const { run, writes, seasons, collectAll, league, syncRuns } = build({ roster: [player('33', { name: 'Patrick Mahomes' })] });

    const outcome = await run();

    expect(writes).toHaveLength(1);
    const [write] = writes;
    expect(write.sportLeagueSeasonId).toBe(seasons[0].id);
    expect(write.newPlayers).toEqual([{ participantId: expect.any(String), externalId: '33', name: 'Patrick Mahomes' }]);
    expect(write.newRows).toEqual([{ participantId: write.newPlayers[0].participantId, seasonTeamId: KC, sportLeaguePositionId: QB }]);
    expect(write.movedRows).toEqual([]);
    expect(write.seenPlayerIds).toEqual([write.newPlayers[0].participantId]);
    expect(write.seenAt).toEqual(NOW);
    expect([write.providerId, write.ourKeysProviderIds]).toEqual(['provider-row', ['our-keys-provider']]);
    expect(collectAll).toHaveBeenCalledWith([expect.objectContaining({ externalIds: ['33'], provider: providerRowOfLeague(league) })]);
    expect(outcome).toMatchObject({ changedCount: 2, result: { listed: 1, rostered: 1, written: { total: 2, created: 2 } } });
    const participantId = write.newPlayers[0].participantId;
    const details = syncRuns.move.mock.calls.at(-1)?.[1].details as { writeDiagnostics: { rows: unknown[] } };
    expect(details.writeDiagnostics.rows).toEqual([
      { entityType: SyncWriteSubject.SPORT_LEAGUE_PARTICIPANT, disposition: SyncWriteDisposition.CREATED, internalId: participantId, providerCode: ProviderCode.BALLDONTLIE, externalId: '33', name: 'Patrick Mahomes', after: { name: 'Patrick Mahomes' } },
      { entityType: SyncWriteSubject.SPORT_LEAGUE_SEASON_TEAM_ROSTER_PLAYER, disposition: SyncWriteDisposition.CREATED, internalId: participantId, providerCode: ProviderCode.BALLDONTLIE, externalId: '33', name: 'Patrick Mahomes', after: { seasonTeamId: KC, sportLeaguePositionId: QB } },
    ]);
  });

  it('writes no roster row and no new participant into a Season whose championship year has begun to close, naming each listed player in a YEAR_CLOSED row (#4017)', async () => {
    const { run, writes, syncRuns, findings } = build({ roster: [player('33', { name: 'Patrick Mahomes' }), player('34', { name: 'Travis Kelce' })], years: FROZEN_CHAMPIONSHIP_YEARS });

    const outcome = await run();

    expect(writes).toEqual([]);
    expect(findings.raise).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ changedCount: 0, result: { listed: 2, rostered: 0 } });
    const details = syncRuns.move.mock.calls.at(-1)?.[1].details as { writeDiagnostics: { rows: Array<{ entityType: string; disposition: string; externalId: string }> } };
    expect(details.writeDiagnostics.rows.map((row) => [row.entityType, row.disposition, row.externalId])).toEqual(['33', '34'].map((externalId) => [SyncWriteSubject.SPORT_LEAGUE_SEASON_TEAM_ROSTER_PLAYER, SyncWriteDisposition.YEAR_CLOSED, externalId]));
  });

  it('makes no participant for a new player a provider switch\'s re-map left for a root admin to map, a NOT_MATCHED change row, while a known one held the same way is still rostered', async () => {
    const { run, writes, findings, league, syncRuns } = build({
      roster: [player('33'), player('34'), player('12')],
      ids: { playerIdByExternalId: new Map([['12', 'known-12']]) },
      names: { 'known-12': 'Player 12' },
      heldForMapping: ['33', '12'],
    });

    const outcome = await run();

    expect(findings.playersHeldForMapping).toHaveBeenCalledWith({ sportLeagueId: league.id, provider: providerRowOfLeague(league), providerValues: ['33', '34'] });
    expect(writes[0].newPlayers.map((each) => each.externalId)).toEqual(['34']);
    expect(writes[0].seenPlayerIds).toContain('known-12');
    expect(outcome.result).toMatchObject({ listed: 3, rostered: 2, heldForMapping: 1, written: { created: 3 } });
    const details = syncRuns.move.mock.calls.at(-1)?.[1].details as { writeDiagnostics: { rows: Array<{ disposition: string; externalId?: string }> } };
    expect(details.writeDiagnostics.rows.filter((row) => row.disposition === SyncWriteDisposition.NOT_MATCHED).map((row) => row.externalId)).toEqual(['33']);
  });

  it('rosters a player at a position no field picks (#3715), leaves off one whose position is not one of the league\'s or not sent, and counts them', async () => {
    const { run, writes } = build({
      roster: [player('35', { positionCode: 'K' }), player('36', { positionCode: 'LB' }), player('37', { positionCode: null }), player('38')],
    });

    const outcome = await run();

    expect(writes[0].newPlayers.map((each) => each.externalId)).toEqual(['35', '38']);
    expect(outcome.result).toMatchObject({ listed: 4, rostered: 2, notPlaced: 2 });
  });

  it('leaves off a player on no team, and one whose team is mapped to no team of the league with an unmapped participant finding named for the team as the feed names it, or with no name where the feed sends none', async () => {
    const { run, writes, findings, league } = build({
      roster: [
        player('39', { teamExternalId: null }),
        player('40', { teamExternalId: '99', teamName: 'Buffalo Bills', name: 'Pat Doe' }),
        player('41', { teamExternalId: '98', teamName: null, name: 'Sam Roe' }),
      ],
    });

    const outcome = await run();

    expect(writes[0].newRows).toEqual([]);
    expect(findings.raiseUnmappedParticipants).toHaveBeenCalledWith({
      sportLeagueId: league.id,
      provider: providerRowOfLeague(league),
      participants: [{ externalId: '99', name: 'Buffalo Bills' }, { externalId: '98', name: null }],
    });
    expect(outcome.result).toMatchObject({ listed: 3, rostered: 0, notPlaced: 1, teamUnmapped: 2 });
  });

  it('leaves off a player whose team is mapped but has no row in the Season\'s team list, raising a not-in-Season finding on the team instead of an unmapped one', async () => {
    const { run, writes, findings, league } = build({
      roster: [player('44', { teamExternalId: '50', teamName: 'Buffalo Bills' }), player('45', { teamExternalId: '50' }), player('46')],
      ids: { participantIdByTeamExternalId: new Map([['17', 'participant-kc'], ['50', 'participant-buf']]) },
    });

    const outcome = await run();

    expect(writes[0].newPlayers.map((each) => each.externalId)).toEqual(['46']);
    expect(findings.raiseUnmappedParticipants).toHaveBeenCalledWith(expect.objectContaining({ participants: [] }));
    expect(findings.raise).toHaveBeenCalledWith([{
      kind: ProviderSyncFindingKind.ROSTER_TEAM_NOT_IN_SEASON,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: league.id,
      sportEventId: null,
      providerId: 'provider-row',
      providerValue: null,
      providerValueName: null,
      participantId: 'participant-buf',
    }]);
    expect(outcome.result).toMatchObject({ listed: 3, rostered: 1, teamUnmapped: 0, teamNotInSeason: 2 });
  });

  it('resolves the league\'s not-in-Season findings for every team the roster now finds in the Season, keeping those still missing', async () => {
    const { run, findings, league } = build({
      roster: [player('47', { teamExternalId: '50' }), player('48')],
      ids: { participantIdByTeamExternalId: new Map([['17', 'participant-kc'], ['50', 'participant-buf']]) },
    });

    await run();

    expect(findings.resolveOfLeague).toHaveBeenCalledWith({
      kind: ProviderSyncFindingKind.ROSTER_TEAM_NOT_IN_SEASON,
      sportLeagueId: league.id,
      exceptParticipantIds: ['participant-buf'],
    });
  });

  it('writes the players that read beside one that could not be, completing its run with item errors, and resolves no warning because a player, team or code is missing from what it read (#4494)', async () => {
    const { run, writes, findings, syncRuns } = build({ listSeasonRoster: jest.fn(async () => ({ rows: [player('47')], failedRows: [UNREAD_PLAYER] })) });

    const outcome = await run();

    expect(writes[0].newPlayers.map((each) => each.externalId)).toEqual(['47']);
    expect(findings.resolveOfLeague).not.toHaveBeenCalled();
    expect(findings.resolveOfProviderExceptValues).not.toHaveBeenCalled();
    expect(syncRuns.rows).toEqual([expect.objectContaining({ status: ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS, errorCount: 1 })]);
    expect(outcome).toMatchObject({ feedRows: { done: 1, failed: 1 } });
  });

  it('writes nothing and fails its run when not one player could be read, taking no stored player off the roster (#4494)', async () => {
    const { run, rosters, syncRuns } = build({ listSeasonRoster: jest.fn(async () => ({ rows: [], failedRows: [UNREAD_PLAYER] })) });

    const outcome = await run();

    expect(rosters.applyRoster).not.toHaveBeenCalled();
    expect(syncRuns.rows).toEqual([expect.objectContaining({ status: ProviderSyncRunStatus.FAILED, errorCount: 1, errorMessage: 'Not one of the 1 rows the provider sent could be used, the first: a player has no name' })]);
    expect(outcome).toMatchObject({ feedRows: { done: 0, failed: 1 } });
  });

  it('leaves off a player the feed lists on several teams without stating which is theirs now, raising one warning naming each whose code names a position, pickable or not (#3715)', async () => {
    const { run, writes, findings, league } = build({
      roster: [
        player('60', { teamExternalId: null, teamName: null, teamsUnstated: true, name: 'Corey Perry' }),
        player('61', { teamExternalId: null, teamName: null, teamsUnstated: true, positionCode: 'K' }),
        player('62'),
      ],
    });

    const outcome = await run();

    expect(writes[0].newPlayers.map((each) => each.externalId)).toEqual(['62']);
    expect(findings.raise).toHaveBeenCalledWith([{
      kind: ProviderSyncFindingKind.ROSTER_PLAYER_TEAMS_UNSTATED,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: league.id,
      sportEventId: null,
      providerId: 'provider-row',
      providerValue: '60',
      providerValueName: 'Corey Perry',
    }, {
      kind: ProviderSyncFindingKind.ROSTER_PLAYER_TEAMS_UNSTATED,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: league.id,
      sportEventId: null,
      providerId: 'provider-row',
      providerValue: '61',
      providerValueName: 'Player 61',
    }]);
    expect(outcome.result).toMatchObject({ listed: 3, rostered: 1, notPlaced: 0, teamsUnstated: 2 });
  });

  it('resolves the league\'s unstated-teams warnings for every player the roster now lists on one team or no longer lists, keeping those still unstated', async () => {
    const { run, findings, league } = build({
      roster: [player('63', { teamExternalId: null, teamName: null, teamsUnstated: true }), player('64')],
    });

    await run();

    expect(findings.resolveOfProviderExceptValues).toHaveBeenCalledWith(providerRowOfLeague(league), {
      kind: ProviderSyncFindingKind.ROSTER_PLAYER_TEAMS_UNSTATED,
      sportLeagueId: league.id,
      exceptProviderValues: ['63'],
    });
  });

  it('leaves off a player on a team whose feed sends no position, never guessing one, and raises one warning naming each (#2930)', async () => {
    const { run, writes, findings, league } = build({
      roster: [
        player('70', { positionCode: null, name: 'No Position' }),
        player('71', { positionCode: null, teamExternalId: null, teamName: null }),
        player('72'),
      ],
    });

    await run();

    expect(writes[0].newPlayers.map((each) => each.externalId)).toEqual(['72']);
    expect(findings.raise).toHaveBeenCalledWith([{
      kind: ProviderSyncFindingKind.ROSTER_PLAYER_POSITION_UNSTATED,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: league.id,
      sportEventId: null,
      providerId: 'provider-row',
      providerValue: '70',
      providerValueName: 'No Position',
    }]);
  });

  it('resolves the league\'s unstated-position warnings for every player the roster now gives a position or no longer lists, keeping those still without one', async () => {
    const { run, findings, league } = build({
      roster: [player('73', { positionCode: null }), player('74')],
    });

    await run();

    expect(findings.resolveOfProviderExceptValues).toHaveBeenCalledWith(providerRowOfLeague(league), {
      kind: ProviderSyncFindingKind.ROSTER_PLAYER_POSITION_UNSTATED,
      sportLeagueId: league.id,
      exceptProviderValues: ['73'],
    });
  });

  it('reads a position code the league states as the feed\'s spelling of none as no position, leaving the player off with the unstated-position warning (#3602)', async () => {
    const { run, writes, findings } = build({
      roster: [player('75', { positionCode: 'NA', name: 'Spelled None' }), player('76')],
    });

    await run();

    expect(writes[0].newPlayers.map((each) => each.externalId)).toEqual(['76']);
    expect(findings.raise).toHaveBeenCalledWith([expect.objectContaining({ kind: ProviderSyncFindingKind.ROSTER_PLAYER_POSITION_UNSTATED, providerValue: '75', providerValueName: 'Spelled None' })]);
    expect(findings.raise).toHaveBeenCalledWith([]);
  });

  it('leaves off a player whose position code the league has no row for, raising one unmapped-position warning per code named by the first player sent with it (#3602)', async () => {
    const { run, writes, findings, league } = build({
      roster: [player('77', { positionCode: 'CB', name: 'First Corner' }), player('78', { positionCode: 'CB', name: 'Second Corner' }), player('79', { positionCode: 'Guard' }), player('80')],
    });

    await run();

    expect(writes[0].newPlayers.map((each) => each.externalId)).toEqual(['80']);
    expect(findings.raise).toHaveBeenCalledWith(['CB', 'Guard'].map((code) => ({
      kind: ProviderSyncFindingKind.POSITION_UNMAPPED,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: league.id,
      sportEventId: null,
      providerId: 'provider-row',
      providerValue: code,
      providerValueName: code === 'CB' ? 'First Corner' : 'Player 79',
    })));
    expect(findings.resolveOfProviderExceptValues).toHaveBeenCalledWith(providerRowOfLeague(league), {
      kind: ProviderSyncFindingKind.POSITION_UNMAPPED,
      sportLeagueId: league.id,
      exceptProviderValues: ['CB', 'Guard'],
    });
  });

  it('raises no unmapped-position warning for a code that names a position no field picks, and resolves every open one when each code is mapped', async () => {
    const { run, findings, league } = build({ roster: [player('81', { positionCode: 'K' }), player('82')] });

    await run();

    expect(findings.raise).not.toHaveBeenCalledWith([expect.objectContaining({ kind: ProviderSyncFindingKind.POSITION_UNMAPPED })]);
    expect(findings.resolveOfProviderExceptValues).toHaveBeenCalledWith(providerRowOfLeague(league), {
      kind: ProviderSyncFindingKind.POSITION_UNMAPPED,
      sportLeagueId: league.id,
      exceptProviderValues: [],
    });
  });

  it('keeps a known player\'s row as it is when the team and position have not changed, renames them when the feed does, and moves them on a trade', async () => {
    const { run, writes, findOurKeysProviderIds } = build({
      roster: [player('41'), player('42', { name: 'New Name' }), player('43')],
      names: { 'p-same': 'Player 41', 'p-renamed': 'Old Name', 'p-traded': 'Player 43' },
      ids: {
        playerIdByExternalId: new Map([['41', 'p-same'], ['42', 'p-renamed'], ['43', 'p-traded']]),
        rowByPlayerId: new Map([
          ['p-same', { seasonTeamId: KC, sportLeaguePositionId: QB }],
          ['p-renamed', { seasonTeamId: KC, sportLeaguePositionId: QB }],
          ['p-traded', { seasonTeamId: 'team-buf', sportLeaguePositionId: QB }],
        ]),
      },
    });

    await run();

    expect(writes[0].newPlayers).toEqual([]);
    expect(writes[0].renamedPlayers).toEqual([{ participantId: 'p-renamed', name: 'New Name' }]);
    expect(writes[0].newRows).toEqual([]);
    expect(writes[0].movedRows).toEqual([{ participantId: 'p-traded', seasonTeamId: KC, sportLeaguePositionId: QB }]);
    expect(writes[0].seenPlayerIds).toEqual(['p-same', 'p-renamed', 'p-traded']);
    // Only a new player needs an id at the providers naming our keys, so none is asked for.
    expect(findOurKeysProviderIds).not.toHaveBeenCalled();
  });

  it('records a completed ROSTER run with what it wrote', async () => {
    const { run, syncRuns } = build({ roster: [player('33')] });

    await run();

    expect(syncRuns.rows).toEqual([expect.objectContaining({ kind: ProviderSyncKind.ROSTER, status: ProviderSyncRunStatus.COMPLETED, changedCount: 2 })]);
  });

  it('reads nothing when the league has no current Season, or the provider has no id for it, and says so on its run', async () => {
    const noCurrent = build({ current: 'none' });
    await noCurrent.run();
    expect(noCurrent.listSeasonRoster).not.toHaveBeenCalled();
    expect(noCurrent.syncRuns.rows[0]).toMatchObject({ status: ProviderSyncRunStatus.COMPLETED, outcomeCode: ProviderSyncRunOutcomeCode.NOTHING_MAPPED, errorMessage: null });

    const unmapped = build({ seasons: [season({ providerSeasonId: null })] });
    await unmapped.run();
    expect(unmapped.listSeasonRoster).not.toHaveBeenCalled();
  });

  it('fails for good when the provider\'s plan refuses the league, and records the run as failed', async () => {
    const refused = jest.fn(async () => { throw new CodedError('PROVIDER_LEAGUE_REFUSED', 'Plan refuses NFL'); });
    const { run, syncRuns, writes } = build({ listSeasonRoster: refused });

    await expect(run()).rejects.toBeInstanceOf(PermanentBackgroundJobError);
    expect(writes).toEqual([]);
    expect(syncRuns.rows[0]).toMatchObject({ status: ProviderSyncRunStatus.FAILED, outcomeCode: null, errorMessage: 'Plan refuses NFL' });
  });

  it('lets the runner try again when the provider is unreachable', async () => {
    const down = jest.fn(async () => { throw new Error('socket hang up'); });
    const { run } = build({ listSeasonRoster: down });

    const failure = await run().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(PermanentBackgroundJobError);
  });
});
