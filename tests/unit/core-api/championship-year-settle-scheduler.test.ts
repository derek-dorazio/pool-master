/**
 * The hourly championship year check (#2666): each OPEN year past its settle date waits on its
 * unfinished contests, queues each league's year end, or settles. The repository is an in-memory
 * stand-in for its port; its reads are tested against Postgres.
 */
import type { ChampionshipYearRepository, ChampionshipYearUnfinishedContest } from '@poolmaster/shared/db';
import { BackgroundJobType, ContestStatus, JobTrigger, ProviderSyncFindingKind, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import { ChampionshipYearSettleScheduler } from '../../../packages/core-api/src/modules/championship/year-settle-service';

const NOW = new Date('2027-02-20T12:00:00.000Z');
const ENDED = new Date('2027-02-15T04:00:00.000Z');

/** A 2026 contest not yet final. */
function unfinished(id: string, leagueId: string, sportLeagueId: string): ChampionshipYearUnfinishedContest {
  return { id, championshipYear: 2026, name: id, status: ContestStatus.ACTIVE, leagueId, leagueName: leagueId, sportLeagueId };
}

function build(years: Partial<ChampionshipYearRepository>) {
  const queued: BackgroundJobRequest[] = [];
  const raised: string[] = [];
  const resolved: string[] = [];
  const repo: ChampionshipYearRepository = {
    findOpenYears: async () => [2026, 2027],
    findAll: async () => [],
    readSettleSeasons: async (askedYears) => new Map(askedYears.map((year) => [
      year,
      [{ sportLeagueId: `nfl-${String(year)}`, slotCount: 1, datedSlotCount: year === 2026 ? 1 : 0, latestEndsAt: ENDED, statCorrectionHours: 48 }],
    ])),
    findUnfinishedContests: async () => [],
    findLeaguesToClose: async () => [],
    settle: async () => true,
    findClosedYearsWithoutStandings: async () => [],
    ...years,
  };
  const scheduler = new ChampionshipYearSettleScheduler({
    years: repo,
    jobs: {
      request: (type, payload, options) => ({ type, payload, dedupeKey: options?.dedupeKey, start: options?.start ?? { trigger: JobTrigger.SCHEDULE } }),
      enqueueAll: async (requests) => { queued.push(...requests); return requests.length; },
    },
    findings: {
      raise: async (findings) => { raised.push(...findings.map((finding) => `${finding.kind}:${finding.sportLeagueId}`)); },
      resolveOfLeague: async ({ sportLeagueId }) => { resolved.push(sportLeagueId); return 1; },
    },
    jobLock: { runExclusive: async (_key, work) => { await work(); return true; } },
    now: () => NOW,
  });
  return { scheduler, queued, raised, resolved };
}

describe('ChampionshipYearSettleScheduler (#2666)', () => {
  it('checks every OPEN year, leaving one whose last slot has no end date open, and settles one past its settle date with nothing left to close', async () => {
    const { scheduler, resolved } = build({});

    await expect(scheduler.checkYears()).resolves.toEqual(new Map([[2026, 'SETTLED'], [2027, 'NOT_DUE']]));
    expect(resolved).toEqual(['nfl-2026']);
  });

  it('raises one waiting finding per sport league of the contests still not final, and queues nothing', async () => {
    const { scheduler, queued, raised } = build({
      findUnfinishedContests: async () => [
        unfinished('pool-1', 'league-1', 'nfl'),
        unfinished('pool-2', 'league-2', 'nfl'),
      ],
    });

    await expect(scheduler.checkYear(2026)).resolves.toBe('WAITING_ON_CONTESTS');
    expect(raised).toEqual([`${ProviderSyncFindingKind.CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST}:nfl`]);
    expect(queued).toEqual([]);
  });

  it('resolves the waiting finding of a sport league whose contests are all final while another\'s contest still holds the year', async () => {
    const { scheduler, raised, resolved } = build({
      readSettleSeasons: async () => new Map([[2026, [
        { sportLeagueId: 'nfl', slotCount: 1, datedSlotCount: 1, latestEndsAt: ENDED, statCorrectionHours: 48 },
        { sportLeagueId: 'nba', slotCount: 1, datedSlotCount: 1, latestEndsAt: ENDED, statCorrectionHours: 48 },
      ]]]),
      findUnfinishedContests: async () => [unfinished('pool-1', 'league-1', 'nba')],
    });

    await expect(scheduler.checkYear(2026)).resolves.toBe('WAITING_ON_CONTESTS');
    expect(raised).toEqual([`${ProviderSyncFindingKind.CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST}:nba`]);
    expect(resolved).toEqual(['nfl']);
  });

  it('queues one year end per league still to close, held to one waiting per league and year, in one insert', async () => {
    const { scheduler, queued } = build({ findLeaguesToClose: async () => ['league-1', 'league-2'] });

    await expect(scheduler.checkYear(2026)).resolves.toBe('CLOSING_LEAGUES');
    expect(queued).toEqual([
      expect.objectContaining({ type: BackgroundJobType.CLOSE_LEAGUE_CHAMPIONSHIP_YEAR, payload: { leagueId: 'league-1', championshipYear: 2026 }, dedupeKey: 'CLOSE_LEAGUE_CHAMPIONSHIP_YEAR:league-1:2026' }),
      expect.objectContaining({ payload: { leagueId: 'league-2', championshipYear: 2026 }, dedupeKey: 'CLOSE_LEAGUE_CHAMPIONSHIP_YEAR:league-2:2026' }),
    ]);
  });

  it('waits until the settle date: the last slot end plus its provider league\'s correction hours', async () => {
    const { scheduler } = build({ readSettleSeasons: async () => new Map([[2026, [{ sportLeagueId: 'nfl', slotCount: 1, datedSlotCount: 1, latestEndsAt: new Date('2027-02-19T00:00:00.000Z'), statCorrectionHours: 48 }]]]) });

    await expect(scheduler.checkYear(2026)).resolves.toBe('NOT_DUE');
  });

  it('queues the year end of each league year closed with no standings stored, in one insert, and nothing once none is left', async () => {
    const { scheduler, queued } = build({
      findOpenYears: async () => [],
      findClosedYearsWithoutStandings: async () => [{ leagueId: 'league-1', championshipYear: 2024 }, { leagueId: 'league-2', championshipYear: 2025 }],
    });

    await scheduler.checkYears();
    expect(queued).toEqual([
      expect.objectContaining({ type: BackgroundJobType.CLOSE_LEAGUE_CHAMPIONSHIP_YEAR, payload: { leagueId: 'league-1', championshipYear: 2024 }, dedupeKey: 'CLOSE_LEAGUE_CHAMPIONSHIP_YEAR:league-1:2024' }),
      expect.objectContaining({ payload: { leagueId: 'league-2', championshipYear: 2025 }, dedupeKey: 'CLOSE_LEAGUE_CHAMPIONSHIP_YEAR:league-2:2025' }),
    ]);

    const none = build({ findOpenYears: async () => [] });
    await none.scheduler.checkYears();
    expect(none.queued).toEqual([]);
  });

  it('runs on the timer only on the task holding its lock, and starts and stops cleanly', async () => {
    const { scheduler } = build({ findOpenYears: async () => [] });

    await expect(scheduler.runCheck()).resolves.toBeUndefined();
    scheduler.start();
    scheduler.stop();
  });
});
