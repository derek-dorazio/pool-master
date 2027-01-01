/**
 * The CHECK_CHAMPIONSHIP_YEAR job (#2922): one unsettled year's check, which reads the year again when
 * it runs and is not yet due, waits on its contests, queues its leagues' year ends, or settles it.
 * The repository is an in-memory stand-in for its port; its reads are tested against Postgres.
 */
import type { ChampionshipYearRepository, ChampionshipYearUnfinishedContest, ContestYearReader } from '@poolmaster/shared/db';
import { JobStartedAs, BackgroundJobType, ContestStatus, JobTrigger, ProviderSyncFindingKind, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import { DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import type { SettleSeasons } from '../../../packages/core-api/src/modules/championship/settle-seasons';
import { ChampionshipYearCheck } from '../../../packages/core-api/src/modules/championship/year-check-service';
import { fakeLogger } from '../../support/fake-logger';
import { endOfAnswer } from '../../support/job-answers';

const NOW = new Date('2027-02-20T12:00:00.000Z');
const ENDED = new Date('2027-02-15T04:00:00.000Z');

type CheckReads = Pick<ChampionshipYearRepository, 'startClosing' | 'settle'> & Pick<SettleSeasons, 'readSettleSeasons'> & Pick<ContestYearReader, 'findUnfinishedOfYears' | 'findLeaguesToClose'>;

/** A 2026 contest not yet final. */
function unfinished(id: string, leagueId: string, sportLeagueId: string): ChampionshipYearUnfinishedContest {
  return { id, championshipYear: 2026, name: id, status: ContestStatus.ACTIVE, leagueId, sportLeagueSeasonId: `${sportLeagueId}-2026` };
}

function build(years: Partial<CheckReads>, written: (requests: readonly BackgroundJobRequest[]) => number = (requests) => requests.length) {
  const queued: BackgroundJobRequest[] = [];
  const raised: string[] = [];
  const resolveCalls: string[][] = [];
  const settled: number[] = [];
  /** The year moves made, in order (#4017). */
  const moves: string[] = [];
  const repo: CheckReads = {
    readSettleSeasons: async (askedYears) => new Map(askedYears.map((year) => [
      year,
      [{ sportLeagueId: 'nfl', sportLeagueSeasonId: 'nfl-2026', slotCount: 1, datedSlotCount: 1, latestEndsAt: ENDED, statCorrectionHours: 48 }],
    ])),
    findUnfinishedOfYears: async () => [],
    findLeaguesToClose: async () => [],
    startClosing: async (year) => { moves.push(`CLOSING:${year}`); return true; },
    settle: async (year) => { moves.push(`SETTLED:${year}`); settled.push(year); return true; },
    ...years,
  };
  const check = new ChampionshipYearCheck({
    years: repo,
    settleSeasons: repo,
    contestYears: repo,
    jobs: { request: (type, payload, options) => ({ type, payload, dedupeKey: options.dedupeKey ?? undefined, start: { trigger: JobTrigger.SCHEDULE }, startedAs: JobStartedAs.FOLLOW_UP }) },
    findings: {
      raise: async (findings) => { raised.push(...findings.map((finding) => `${finding.kind}:${finding.sportLeagueId}`)); },
      resolveOfLeagues: async ({ sportLeagueIds }) => { resolveCalls.push([...sportLeagueIds]); return sportLeagueIds.length; },
    },
    now: () => NOW,
  });
  /** The job as the runner ends it: the year ends it answers are queued, and its end is told how many were written. */
  const checkJobYear = async (payload: { championshipYear: number }) => endOfAnswer(
    await check.checkJobYear(payload),
    async (requests) => { queued.push(...requests); return written(requests); },
  );
  return { check: { checkJobYear, checkYear: (year: number) => check.checkYear(year) }, queued, raised, resolveCalls, settled, moves };
}

describe('CHECK_CHAMPIONSHIP_YEAR job (#2922)', () => {
  it('settles a year past its settle date with every contest final and every league closed, resolving its sport leagues\' waiting findings, and keeps a row saying so', async () => {
    const { check, resolveCalls, settled } = build({});

    await expect(check.checkJobYear({ championshipYear: 2026 })).resolves.toEqual({ changedCount: 1, result: { championshipYear: 2026, outcome: 'SETTLED' } });
    expect(settled).toEqual([2026]);
    expect(resolveCalls).toEqual([['nfl']]);
  });

  it('leaves no row and writes nothing for a year whose settle date moved later after the check queued it', async () => {
    const { check, queued, raised, resolveCalls, settled } = build({
      readSettleSeasons: async () => new Map([[2026, [{ sportLeagueId: 'nfl', sportLeagueSeasonId: 'nfl-2026', slotCount: 1, datedSlotCount: 1, latestEndsAt: new Date('2027-02-19T00:00:00.000Z'), statCorrectionHours: 48 }]]]),
    });

    await expect(check.checkJobYear({ championshipYear: 2026 })).resolves.toBe(DISCARD_BACKGROUND_JOB);
    expect({ queued, raised, resolveCalls, settled }).toEqual({ queued: [], raised: [], resolveCalls: [], settled: [] });
  });

  it('moves the year to CLOSING before its leagues\' year ends are queued, and straight on to SETTLED where no league has a contest in it', async () => {
    const leagues = build({ findLeaguesToClose: async () => ['league-1'] });
    const none = build({});

    await leagues.check.checkJobYear({ championshipYear: 2026 });
    await none.check.checkJobYear({ championshipYear: 2026 });

    expect(leagues.moves).toEqual(['CLOSING:2026']);
    expect(none.moves).toEqual(['CLOSING:2026', 'SETTLED:2026']);
  });

  it('leaves a year OPEN while its settle date has not come or a contest in it is not final, so a correction still counts', async () => {
    const early = build({ readSettleSeasons: async () => new Map([[2026, [{ sportLeagueId: 'nfl', sportLeagueSeasonId: 'nfl-2026', slotCount: 1, datedSlotCount: 1, latestEndsAt: new Date('2027-02-19T00:00:00.000Z'), statCorrectionHours: 48 }]]]) });
    const waiting = build({ findUnfinishedOfYears: async () => [unfinished('pool-1', 'league-1', 'nfl')] });

    await early.check.checkJobYear({ championshipYear: 2026 });
    await waiting.check.checkJobYear({ championshipYear: 2026 });

    expect([early.moves, waiting.moves]).toEqual([[], []]);
  });

  it('raises one waiting finding per sport league of the contests still not final, queues and settles nothing, and leaves no row: the finding is the record', async () => {
    const { check, queued, raised, settled } = build({
      findUnfinishedOfYears: async () => [
        unfinished('pool-1', 'league-1', 'nfl'),
        unfinished('pool-2', 'league-2', 'nfl'),
      ],
    });

    await expect(check.checkYear(2026)).resolves.toEqual({ outcome: 'WAITING_ON_CONTESTS', changedCount: 1 });
    await expect(check.checkJobYear({ championshipYear: 2026 })).resolves.toBe(DISCARD_BACKGROUND_JOB);
    expect(raised).toEqual([`${ProviderSyncFindingKind.CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST}:nfl`, `${ProviderSyncFindingKind.CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST}:nfl`]);
    expect(queued).toEqual([]);
    expect(settled).toEqual([]);
  });

  it('resolves, in one call, the waiting findings of every sport league whose contests are all final while another\'s contest still holds the year', async () => {
    const { check, raised, resolveCalls } = build({
      readSettleSeasons: async () => new Map([[2026, [
        { sportLeagueId: 'nfl', sportLeagueSeasonId: 'nfl-2026', slotCount: 1, datedSlotCount: 1, latestEndsAt: ENDED, statCorrectionHours: 48 },
        { sportLeagueId: 'nba', sportLeagueSeasonId: 'nba-2026', slotCount: 1, datedSlotCount: 1, latestEndsAt: ENDED, statCorrectionHours: 48 },
        { sportLeagueId: 'nhl', sportLeagueSeasonId: 'nhl-2026', slotCount: 1, datedSlotCount: 1, latestEndsAt: ENDED, statCorrectionHours: 48 },
      ]]]),
      findUnfinishedOfYears: async () => [unfinished('pool-1', 'league-1', 'nba')],
    });

    await expect(check.checkYear(2026)).resolves.toEqual({ outcome: 'WAITING_ON_CONTESTS', changedCount: 1 });
    expect(raised).toEqual([`${ProviderSyncFindingKind.CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST}:nba`]);
    expect(resolveCalls).toEqual([['nfl', 'nhl']]);
  });

  it('queues one year end per league still to close, held to one waiting per league and year, in one insert, and settles nothing yet', async () => {
    const { check, queued, settled } = build({ findLeaguesToClose: async () => ['league-1', 'league-2'] });

    await expect(check.checkJobYear({ championshipYear: 2026 })).resolves.toEqual({ changedCount: 3, result: { championshipYear: 2026, outcome: 'CLOSING_LEAGUES' } });
    expect(queued).toEqual([
      expect.objectContaining({ type: BackgroundJobType.CLOSE_LEAGUE_CHAMPIONSHIP_YEAR, payload: { leagueId: 'league-1', championshipYear: 2026 }, dedupeKey: 'CLOSE_LEAGUE_CHAMPIONSHIP_YEAR:league-1:2026' }),
      expect.objectContaining({ payload: { leagueId: 'league-2', championshipYear: 2026 }, dedupeKey: 'CLOSE_LEAGUE_CHAMPIONSHIP_YEAR:league-2:2026' }),
    ]);
    expect(settled).toEqual([]);
  });

  it('leaves no row when the year is already CLOSING and every league\'s year end is already waiting: the check changed nothing', async () => {
    const { check, settled } = build({ startClosing: async () => false, findLeaguesToClose: async () => ['league-1', 'league-2'] }, () => 0);

    await expect(check.checkJobYear({ championshipYear: 2026 })).resolves.toBe(DISCARD_BACKGROUND_JOB);
    expect(settled).toEqual([]);
  });

  it('leaves no row for a year already settled: the settle changes nothing', async () => {
    const { check } = build({ startClosing: async () => false, settle: async () => false });

    await expect(check.checkJobYear({ championshipYear: 2026 })).resolves.toBe(DISCARD_BACKGROUND_JOB);
  });

  it('checks against the clock when no time is given, and logs the year it settled', async () => {
    const logger = fakeLogger();
    const check = new ChampionshipYearCheck({
      now: () => new Date(),
      years: { startClosing: async () => true, settle: async () => true },
      settleSeasons: { readSettleSeasons: async () => new Map([[2020, [{ sportLeagueId: 'nfl', sportLeagueSeasonId: 'nfl-2026', slotCount: 1, datedSlotCount: 1, latestEndsAt: new Date('2021-02-08T00:00:00.000Z'), statCorrectionHours: 48 }]]]) },
      contestYears: { findUnfinishedOfYears: async () => [], findLeaguesToClose: async () => [] },
      jobs: { request: (type, payload) => ({ type, payload, start: { trigger: JobTrigger.SCHEDULE }, startedAs: JobStartedAs.FOLLOW_UP }) },
      findings: { raise: async () => undefined, resolveOfLeagues: async () => 0 },
      logger,
    });

    await expect(check.checkYear(2020)).resolves.toEqual({ outcome: 'SETTLED', changedCount: 1 });
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ action: 'championship.year.settled' }), 'Settled a championship year');
  });
});
