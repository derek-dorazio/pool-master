import { boxScoresAnswering, fetchThenWrite } from '../../support/fetch-then-write';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import { JobTrigger, ProviderSyncKind, ProviderSyncRunOutcomeCode, ProviderSyncRunStatus, type ProviderSyncRun, ProviderCode, SyncWriteDisposition, SyncWriteSubject } from '../../../packages/shared/domain';
import { EventBoxScoreSync } from '../../../packages/core-api/src/modules/ingestion/stats/event-box-score-sync';
import type { GameBoxScoreSyncResult } from '../../../packages/core-api/src/modules/ingestion/stats/game-box-score-sync';
import { PermanentBackgroundJobError } from '../../../packages/core-api/src/modules/background-jobs/background-job-runner';
import { ProviderRateLimitedError } from '../../../packages/core-api/src/modules/ingestion/core/provider-call-policy';
import { FetchingJobRunMarks, ProviderSyncRunLedger } from '../../../packages/core-api/src/modules/ingestion/persistence/provider-sync-run-ledger';
import type { ProviderSyncRunRepository } from '../../../packages/shared/db';
import { buildProviderMapping, buildSportLeague, buildProviderSyncRun } from '../../factories';
import { syncedBy } from '../../support/selected-mapping';
import { summarizeSyncWriteRows } from '../../../packages/core-api/src/modules/ingestion/core/sync-write-diagnostics';
import type { WholeSportLeague } from '../../support/sport-league-reads';
import { syncWriteDispositionDefinitions } from '../../../packages/core-api/src/composition/definitions';

/** A read that rewrote one Game's stat rows (#3283). */
const ONE_GAME_WRITTEN = summarizeSyncWriteRows([{ entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME_PLAYER_STAT, disposition: SyncWriteDisposition.UPDATED, internalId: 'game-1', before: { statRows: 1 }, after: { statRows: 2 } }]);
const NO_REFUSALS = { playersNotInGame: 0, playersNotInGameTeamUnmapped: 0, playersUnmapped: 0, gamesChangedAfterSettlement: 0 };

/**
 * An event's box score job (#2026): it reads the due Games' box scores through the league's box
 * score sync and records one BOX_SCORES sync run, completed with what it wrote, completed with
 * nothing read on a plan with no player stats, or failed with why.
 */

const LEAGUE_ID = '00000000-0000-4000-8000-000000000001';
const EVENT_ID = '00000000-0000-4000-8000-000000000002';
const GAME_ID = '00000000-0000-4000-8000-000000000003';
const NOW = new Date('2027-01-11T20:00:00.000Z');

function harness(options: { league?: WholeSportLeague | null; result?: () => Promise<GameBoxScoreSyncResult> } = {}) {
  const league = options.league === undefined
    ? buildSportLeague({ id: LEAGUE_ID, syncProviders: syncedBy(buildProviderMapping({ providerLeagueCode: 'nfl' }))})
    : options.league;
  const created: ProviderSyncRun[] = [];
  const updates: Array<{ id: string; status: string; startedAt?: Date | null; outcomeCode: string | null; errorMessage: string | null; stats: Record<string, number>; changedCount: number | null; errorCount: number }> = [];
  const checked: string[] = [];
  const asked: Array<readonly string[]> = [];
  const unused = () => Promise.reject(new Error('not used by the box score job'));
  const statusById = new Map<string, ProviderSyncRun['status']>();
  const syncRuns: ProviderSyncRunRepository = {
    create: (run) => {
      const row = buildProviderSyncRun({ ...run, id: `run-${String(created.length + 1)}`, createdAt: NOW });
      created.push(row);
      return Promise.resolve(row);
    },
    move: (id, patch) => {
      const { move, ...rest } = patch;
      updates.push({ id, status: move.to, ...rest });
      statusById.set(id, move.to);
      return Promise.resolve(true);
    },
    findByBackgroundJobIds: (jobIds) => Promise.resolve(created
      .filter((row) => row.backgroundJobId !== null && jobIds.includes(row.backgroundJobId))
      .map((row) => ({ ...row, status: statusById.get(row.id) ?? row.status }))),
    findSubmittedOfJob: (jobId, kind) => Promise.resolve(created.find((row) => row.backgroundJobId === jobId && row.kind === kind && (statusById.get(row.id) ?? row.status) === 'SUBMITTED') ?? null),
    findInProgressOfJob: (jobId) => Promise.resolve(created
      .filter((row) => row.backgroundJobId === jobId && (statusById.get(row.id) ?? row.status) === 'IN_PROGRESS')
      .map((row) => ({ ...row, status: 'IN_PROGRESS' as const }))),
    failInterrupted: () => Promise.resolve([]),
    createWithJob: unused,
    findById: unused,
    findManyByIds: unused,
    findScoresLastChanged: unused,
    findLatestOfLeague: unused,
    findLatestOfEvents: unused,
    clearDetailsBatchSubmittedBefore: unused,
    deleteBatchSubmittedBefore: unused,
    countFinishedByProvider: unused,
  };
  const runLedger = new ProviderSyncRunLedger(syncRuns, syncWriteDispositionDefinitions, () => NOW, undefined, {
    checkRunOutcome: (_run, status) => { checked.push(status); return Promise.resolve(); },
    checkEvent: () => Promise.resolve(),
  });
  const interruptedRuns = jest.spyOn(runLedger, 'failInterruptedRunsOfJob').mockImplementation(async (_jobId: string) => { asked.push(['interrupted runs failed']); return 1; });
  const sync = new EventBoxScoreSync({
    sportLeagues: { findSyncProvidersOf: () => Promise.resolve(league) },
    boxScores: boxScoresAnswering((_sportLeagueId, _sportEventId, gameIds) => {
      asked.push(gameIds);
      return options.result?.() ?? Promise.resolve({ planHasStats: true as const, gamesRead: 1, usedRows: 1, ...NO_REFUSALS, writeDiagnostics: ONE_GAME_WRITTEN });
    }),
    runMarks: new FetchingJobRunMarks(runLedger, passThroughUnitOfWork),
    runLedger,
  });
  const run = (attempt = 1) => fetchThenWrite(sync.fetch({ sportLeagueId: LEAGUE_ID, sportEventId: EVENT_ID, sportEventRoundMatchGameIds: [GAME_ID] }, { jobId: 'job-1', attempt, trigger: JobTrigger.SCHEDULE }));
  return { run, created, updates, checked, asked, interruptedRuns };
}

describe('EventBoxScoreSync', () => {
  it('on a retry, fails the run an earlier try of its job left in progress before it reads again (#1828)', async () => {
    const { run, asked, interruptedRuns } = harness();

    await run(2);

    expect(interruptedRuns).toHaveBeenCalledWith('job-1');
    expect(asked).toEqual([['interrupted runs failed'], [GAME_ID]]);
  });

  it('on a first try, fails no earlier run', async () => {
    const { run, interruptedRuns } = harness();

    await run(1);

    expect(interruptedRuns).not.toHaveBeenCalled();
  });

  it('reads the named Games\' box scores and completes one BOX_SCORES run of the event with what it wrote', async () => {
    const { run, created, updates, checked, asked } = harness();

    const outcome = await run();

    expect(asked).toEqual([[GAME_ID]]);
    expect(created).toEqual([expect.objectContaining({ kind: ProviderSyncKind.BOX_SCORES, sportLeagueId: LEAGUE_ID, sportEventId: EVENT_ID, backgroundJobId: 'job-1', status: ProviderSyncRunStatus.IN_PROGRESS })]);
    expect(updates).toEqual([expect.objectContaining({
      id: 'run-1', status: ProviderSyncRunStatus.COMPLETED, changedCount: 1, errorCount: 0,
      outcomeCode: null,
      errorMessage: null,
      stats: { gamesRead: 1, ...NO_REFUSALS, writeRows: 1, writeUnchanged: 0, writeCreated: 0, writeUpdated: 1, writeDeleted: 0 },
      details: { writeDiagnostics: ONE_GAME_WRITTEN },
    })]);
    expect(checked).toEqual([ProviderSyncRunStatus.COMPLETED]);
    expect(outcome).toEqual({ changedCount: 1, result: { syncRunId: 'run-1', gamesRead: 1, ...NO_REFUSALS, written: ONE_GAME_WRITTEN.summary }, feedRows: { done: 1, failed: 0 } });
  });

  it('completes the run having read nothing when the provider\'s plan has no player stats', async () => {
    const { run, updates } = harness({ result: () => Promise.resolve({ planHasStats: false }) });

    const outcome = await run();

    expect(updates).toEqual([expect.objectContaining({ status: ProviderSyncRunStatus.COMPLETED, changedCount: 0, outcomeCode: ProviderSyncRunOutcomeCode.NO_PLAYER_STATS, errorMessage: null })]);
    expect(outcome).toEqual({ changedCount: 0, result: { syncRunId: 'run-1', planHasStats: false } });
  });

  it('fails the run with the error and throws it again, so the job is retried', async () => {
    const { run, updates, checked } = harness({ result: () => Promise.reject(new Error('feed down')) });

    await expect(run()).rejects.toThrow('feed down');

    expect(updates).toEqual([expect.objectContaining({ status: ProviderSyncRunStatus.FAILED, outcomeCode: null, errorMessage: 'feed down', errorCount: 1, changedCount: null })]);
    expect(checked).toEqual([ProviderSyncRunStatus.FAILED]);
  });

  it('puts its run back to SUBMITTED with no failed-sync finding when the provider turns it away for now, and runs that same run on the job\'s next try', async () => {
    let refusals = 1;
    const { run, created, updates, checked } = harness({
      result: () => (refusals-- > 0
        ? Promise.reject(new ProviderRateLimitedError(ProviderCode.BALLDONTLIE, new Date(NOW.getTime() + 60_000), 'its circuit is open'))
        : Promise.resolve({ planHasStats: true as const, gamesRead: 1, usedRows: 1, ...NO_REFUSALS, writeDiagnostics: ONE_GAME_WRITTEN })),
    });

    await expect(run()).rejects.toBeInstanceOf(ProviderRateLimitedError);
    expect(updates).toEqual([expect.objectContaining({ id: 'run-1', status: ProviderSyncRunStatus.SUBMITTED, startedAt: null, errorMessage: null, errorCount: 0 })]);
    expect(checked).toEqual([]);

    // A deferred try does not count, so the next try is the same attempt.
    await run();

    expect(created).toHaveLength(1);
    expect(updates.map((update) => [update.id, update.status])).toEqual([
      ['run-1', ProviderSyncRunStatus.SUBMITTED],
      ['run-1', ProviderSyncRunStatus.IN_PROGRESS],
      ['run-1', ProviderSyncRunStatus.COMPLETED],
    ]);
    expect(checked).toEqual([ProviderSyncRunStatus.COMPLETED]);
  });

  it('gives up for good, recording no run, when the league is gone or no provider syncs it any more', async () => {
    const gone = harness({ league: null });
    await expect(gone.run()).rejects.toBeInstanceOf(PermanentBackgroundJobError);
    expect(gone.created).toEqual([]);

    const unsynced = harness({ league: buildSportLeague({ id: LEAGUE_ID, syncProviders: []}) });
    await expect(unsynced.run()).rejects.toThrow('No provider syncs');
    expect(unsynced.created).toEqual([]);
  });
});
