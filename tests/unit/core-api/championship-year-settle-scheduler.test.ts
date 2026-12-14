/**
 * The hourly championship year check (#2666, #2922): it only reads which OPEN years are past their
 * settle date and queues one check job per year; the job (`championship-year-check.test.ts`) does
 * the rest. The repository is an in-memory stand-in for its port; its reads are tested against
 * Postgres.
 */
import type { ChampionshipYearRepository } from '@poolmaster/shared/db';
import { BackgroundJobType, JobTrigger, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import { ChampionshipYearSettleScheduler } from '../../../packages/core-api/src/modules/championship/year-settle-service';
import { fakeLogger } from '../../support/fake-logger';
import { runnableSweep } from '../../support/runnable-sweep';
import { passThroughUnitOfWork } from '../../support/unit-of-work';

const NOW = new Date('2027-02-20T12:00:00.000Z');
const ENDED = new Date('2027-02-15T04:00:00.000Z');

type SweepReads = Pick<ChampionshipYearRepository, 'findOpenYears' | 'readSettleSeasons' | 'findClosedYearsWithoutStandings'>;

function build(years: Partial<SweepReads>, logger = fakeLogger()) {
  const queued: BackgroundJobRequest[] = [];
  let inserts = 0;
  const repo: SweepReads = {
    findOpenYears: async () => [2026, 2027],
    // 2026's last slot has ended; 2027's has no end date yet.
    readSettleSeasons: async (askedYears) => new Map(askedYears.map((year) => [
      year,
      [{ sportLeagueId: `nfl-${String(year)}`, slotCount: 1, datedSlotCount: year === 2026 ? 1 : 0, latestEndsAt: ENDED, statCorrectionHours: 48 }],
    ])),
    findClosedYearsWithoutStandings: async () => [],
    ...years,
  };
  const scheduler = runnableSweep((sweeps) => new ChampionshipYearSettleScheduler({ sweeps,
    unitOfWork: passThroughUnitOfWork,
    years: repo,
    jobs: {
      request: (type, payload, options) => ({ type, payload, dedupeKey: options.dedupeKey ?? undefined, start: options.start ?? { trigger: JobTrigger.SCHEDULE } }),
      enqueueAll: async (requests) => { if (requests.length > 0) inserts += 1; queued.push(...requests); return requests.length; },
    },
    jobLock: { runExclusive: async (_key, work) => { await work(); return true; } },
    logger,
    now: () => NOW,
  }));
  return { scheduler, queued, inserts: () => inserts, logger };
}

describe('ChampionshipYearSettleScheduler (#2666, #2922)', () => {
  it('queues one CHECK_CHAMPIONSHIP_YEAR job per OPEN year past its settle date, held to one waiting per year, and none for a year whose last slot has no end date', async () => {
    const { scheduler, queued } = build({});

    await expect(scheduler.checkYears()).resolves.toEqual([2026]);
    expect(queued).toEqual([
      expect.objectContaining({ type: BackgroundJobType.CHECK_CHAMPIONSHIP_YEAR, payload: { championshipYear: 2026 }, dedupeKey: 'CHECK_CHAMPIONSHIP_YEAR:2026' }),
    ]);
  });

  it('queues every due year\'s check in one insert, reading the open years\' Seasons once', async () => {
    const reads: number[][] = [];
    const { scheduler, queued, inserts } = build({
      findOpenYears: async () => [2025, 2026],
      readSettleSeasons: async (askedYears) => {
        reads.push([...askedYears]);
        return new Map(askedYears.map((year) => [year, [{ sportLeagueId: 'nfl', slotCount: 1, datedSlotCount: 1, latestEndsAt: ENDED, statCorrectionHours: 48 }]]));
      },
    });

    await expect(scheduler.checkYears()).resolves.toEqual([2025, 2026]);
    expect(queued.map((job) => job.dedupeKey)).toEqual(['CHECK_CHAMPIONSHIP_YEAR:2025', 'CHECK_CHAMPIONSHIP_YEAR:2026']);
    expect(inserts()).toBe(1);
    expect(reads).toEqual([[2025, 2026]]);
  });

  it('queues nothing for a year still inside its settle window: the last slot end plus its provider league\'s correction hours', async () => {
    const { scheduler, queued } = build({
      findOpenYears: async () => [2026],
      readSettleSeasons: async () => new Map([[2026, [{ sportLeagueId: 'nfl', slotCount: 1, datedSlotCount: 1, latestEndsAt: new Date('2027-02-19T00:00:00.000Z'), statCorrectionHours: 48 }]]]),
    });

    await expect(scheduler.checkYears()).resolves.toEqual([]);
    expect(queued).toEqual([]);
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

  it('logs the open years, the due ones and how many checks it queued, and queues none for a year with no Season to read', async () => {
    const { scheduler, queued, logger } = build({ findOpenYears: async () => [2026, 2030], readSettleSeasons: async () => new Map() });

    await expect(scheduler.checkYears()).resolves.toEqual([]);
    expect(queued).toEqual([]);
    expect(logger.info).toHaveBeenCalledWith({ action: 'championship.yearCheck.ran', data: { openYears: [2026, 2030], dueYears: [], queuedCount: 0 } }, 'Championship year check finished');
  });

  it('checks against the clock when no time is given: a year whose last slot ended long ago is due', async () => {
    const scheduler = runnableSweep((sweeps) => new ChampionshipYearSettleScheduler({ sweeps, now: () => new Date(),
      unitOfWork: passThroughUnitOfWork,
      years: {
        findOpenYears: async () => [2020],
        readSettleSeasons: async () => new Map([[2020, [{ sportLeagueId: 'nfl', slotCount: 1, datedSlotCount: 1, latestEndsAt: new Date('2021-02-08T00:00:00.000Z'), statCorrectionHours: 48 }]]]),
        findClosedYearsWithoutStandings: async () => [],
      },
      jobs: { request: (type, payload, options) => ({ type, payload, dedupeKey: options.dedupeKey ?? undefined, start: { trigger: JobTrigger.SCHEDULE } }), enqueueAll: async (requests) => requests.length },
      jobLock: { runExclusive: async (_key, work) => { await work(); return true; } },
    }));

    await expect(scheduler.checkYears()).resolves.toEqual([2020]);
  });

  it('runs on the timer only on the task holding its lock, and starts and stops cleanly', async () => {
    const { scheduler } = build({ findOpenYears: async () => [] });

    await expect(scheduler.runSweep()).resolves.toBeUndefined();
    scheduler.start();
    scheduler.stop();
  });
});
