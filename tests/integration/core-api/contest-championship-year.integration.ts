import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
/**
 * A contest's championship year (#2021) in real Postgres: the year close and the championship
 * calendar's reads, and the key that holds a contest's year to its Season's. No mocks.
 */
import { beforeEach, expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { JobSchedule, BackgroundJobType, ProviderSyncFindingKind, ProviderSyncFindingSeverity, SeasonSlotStatus, SlotKind, Sport, StartPrecision, championshipCalendar, type ChampionshipCalendarInput } from '@poolmaster/shared/domain';
import type { ChampionshipYearAdminListResponse } from '@poolmaster/shared/dto';
import { ChampionshipYearSettleScheduler } from '../../../packages/core-api/src/modules/championship/year-settle-service';
import { ChampionshipYearCheck } from '../../../packages/core-api/src/modules/championship/year-check-service';
import { DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { asJobUnit, asWriteRoute, cleanupTestData, createTestUser, deliverQueuedIntegrationEmail, ensureSeasonCupDefinition, getApp, getAppPrisma, getPrisma, integrationAdapters, integrationBackgroundJobs, integrationOwners, integrationSeasonCompetitionStatuses, integrationSyncFindings, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { championshipYearCloser } from '../closed-league-years';
import { fixtureSeasonId } from '../../support/event-edition';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';
import { dateSyncedSlot, testSlotIdIn } from '../../support/test-slots';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { anySeason, anySeasonId } from '../../support/contest-rows';
import { StatementVerb, recordStatements, statementsOn } from '../statement-log';
import { CLOSED_ON_DEFAULTS, CLOSED_YEAR_ROW, emptyYearRecord, STANDARD_PROFILE } from '../../support/points-profiles';
import { FINDING_SEEN_AGAIN, expectJobQueuedAgainWritesNothing, expectSecondRunWritesNothing } from '../run-twice';
import { createSlottedEvent } from '../../support/slotted-events';
import { runnableSweep } from '../../support/runnable-sweep';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import { endOfAnswer } from '../../support/job-answers';
import { selectSyncProvider } from '../../support/league-sync';
import { beginClosingYearOf } from '../../support/championship-years';
import { seedEvent } from '../contracts/postgres-rows';
import { reopenChampionshipYears } from '../../support/teardown-writes';
import { TEST_TUNING } from '../../support/system-config';
import { scheduleDoorOf } from '../../support/job-schedule-doors';

/** When the seeded final contests completed: settlement sets the time with the move to Final. */
const FINAL_AT = new Date('2026-02-08T23:30:00.000Z');

beforeAll(async () => {
  await setupIntegrationTests();
  await cleanupTestData();
});
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** The league's commissioner, who made its squads. */
async function commissionerOf(leagueId: string): Promise<string> {
  const membership = await getPrisma().leagueMembership.findFirstOrThrow({ where: { leagueId, role: 'COMMISSIONER' }, select: { userId: true } });
  return membership.userId;
}

/** A league with one squad and a COMPLETED contest in a Season of `championshipYear`. */
async function completedContest(championshipYear: number) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const commissioner = await createTestUser({ firstName: 'Year', lastName: `Keeper${suffix}` });
  const league = await prisma.league.create({ data: { cupName: 'Year Cup', leagueCode: `CYR${suffix.toUpperCase()}`, name: `Year League ${suffix}` } });
  const squad = await prisma.squad.create({ data: { leagueId: league.id, name: `Eagles ${suffix}`, createdBy: commissioner.user.id } });
  const sportLeagueSeasonId = await anySeasonId(prisma, championshipYear);
  const contest = await prisma.contest.create({
    data: { leagueId: league.id, sportLeagueSeasonId, championshipYear, name: `Playoffs ${suffix}`, status: 'COMPLETED', settledAt: FINAL_AT, contestType: 'TIERED' },
  });
  return { league, squad, contest, sportLeagueSeasonId };
}

/**
 * A league that ran contests in one football Season of 2025 of a sport league of its own: two real
 * slots (the Divisional round and the Super Bowl), each with its event, and its contests.
 */
async function footballYear(championshipYear = 2025, ends: { divisional?: Date; superBowl?: Date } = {}) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const sport = await prisma.sport.upsert({ where: { sport: Sport.FOOTBALL }, create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) }, update: {} });
  const sportLeague = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Year Close League ${suffix}` },
  });
  const sportLeagueSeasonId = await fixtureSeasonId(prisma, sportLeague.id, championshipYear);
  // Each round an event on a synced slot, dated as the feed dates it.
  const slot = async (name: string, startDate: Date, endsAt?: Date) => {
    const event = await createSlottedEvent(prisma, { sportLeagueId: sportLeague.id, sportLeagueSeasonId, name: `${name} ${suffix}`, status: 'SCHEDULED', slots: [{ startsAt: startDate, endsAt: endsAt ?? null }] });
    const { sportLeagueSeasonCompetitionSlotId: seasonSlotId } = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    return { event, seasonSlotId };
  };
  const divisional = await slot('Divisional Round', new Date('2026-01-17T21:00:00.000Z'), ends.divisional);
  const superBowl = await slot('Super Bowl', new Date('2026-02-08T23:30:00.000Z'), ends.superBowl);
  const rootAdmin = await createTestUser({ isRootAdmin: true });
  const commissioner = await createTestUser({ firstName: 'Close', lastName: `Keeper${suffix}` });
  const league = await prisma.league.create({ data: { cupName: 'Close Cup', leagueCode: `CLS${suffix.toUpperCase()}`, name: `Close League ${suffix}` } });
  await prisma.leagueMembership.create({ data: { leagueId: league.id, userId: commissioner.user.id, role: 'COMMISSIONER' } });
  const contest = (name: string, status: 'DRAFT' | 'ACTIVE' | 'COMPLETED', seasonSlotId: string) => prisma.contest.create({
    data: {
      leagueId: league.id, sportLeagueSeasonId, championshipYear, name: `${name} ${suffix}`, status, contestType: 'TIERED', ...(status === 'COMPLETED' ? { settledAt: FINAL_AT } : {}),
      seasonSlots: { create: { sportLeagueSeasonCompetitionSlotId: seasonSlotId } },
    },
  });
  // The slot statuses bubble up as their jobs carry them (#2158): every competition of the Season,
  // then every phase, through the one writer of both.
  const bubble = async () => {
    const statuses = integrationSeasonCompetitionStatuses(getAppPrisma());
    const competitions = await prisma.sportLeagueSeasonCompetition.findMany({ where: { sportLeagueSeasonId }, select: { id: true } });
    for (const competition of competitions) {
      await asWriteRoute(() => statuses.refreshCompetition(competition.id));
    }
  };
  const finish = async (seasonSlotId: string) => {
    await setSlotStatusByHand(prisma, [seasonSlotId], SeasonSlotStatus.COMPLETED, rootAdmin.user.id);
    await bubble();
  };
  return { rootAdmin, league, sportLeague, sportLeagueSeasonId, divisional, superBowl, contest, finish, bubble, key: { leagueId: league.id, championshipYear } };
}

/** The CLOSE_LEAGUE_CHAMPIONSHIP_YEAR job's close, as the job runs it. */
const closer = (now: Date) => championshipYearCloser(() => now);

/** The league's closed year rows, each with when it closed and the profiles it froze. */
async function closedYearRows(leagueId: string) {
  return getPrisma().leagueChampionshipYear.findMany({ where: { leagueId }, select: { championshipYear: true, closedAt: true, platformPointsProfileId: true, platformChampionshipProfileId: true } });
}

/** The year in review jobs queued for the league's years (#2666). */
async function yearReviewJobs(leagueId: string): Promise<Array<{ payload: unknown }>> {
  return getPrisma().backgroundJob.findMany({ where: { type: 'YEAR_IN_REVIEW_EMAILS', dedupeKey: { startsWith: `YEAR_IN_REVIEW_EMAILS:${leagueId}:` } }, select: { payload: true } });
}

describe('a contest\'s championship year (#2021)', () => {
  it('refuses a contest whose championship year disagrees with its Season\'s, so the two can never drift apart', async () => {
    const { league, sportLeagueSeasonId } = await completedContest(2025);

    await expect(getPrisma().contest.create({
      data: { leagueId: league.id, sportLeagueSeasonId, championshipYear: 2026, name: 'Drifted', status: 'DRAFT', contestType: 'TIERED' },
    })).rejects.toThrow(/contests_season_year_fkey/);
  });
});

describe('the year-end job against Postgres (#2021, #2666)', () => {
  const AFTER_SUPER_BOWL = new Date('2026-02-10T12:00:00.000Z');

  it('holds the year open while a contest in it is still live, then closes it once that contest goes final, writing each squad\'s final place with the close', async () => {
    const year = await footballYear();
    const squad = await getPrisma().squad.create({ data: { leagueId: year.league.id, name: 'Eagles', createdBy: await commissionerOf(year.league.id) } });
    const live = await year.contest('Super Bowl squares', 'ACTIVE', year.superBowl.seasonSlotId);

    await expect(closer(AFTER_SUPER_BOWL).closeJobYear(year.key)).resolves.toEqual({ changedCount: 0 });

    await getPrisma().contest.update({ where: { id: live.id }, data: { status: 'COMPLETED', settledAt: FINAL_AT } });
    await expect(closer(AFTER_SUPER_BOWL).closeJobYear(year.key)).resolves.toEqual({ changedCount: 1 });
    expect(await closedYearRows(year.league.id)).toEqual([{ championshipYear: 2025, closedAt: AFTER_SUPER_BOWL, ...CLOSED_ON_DEFAULTS }]);
    expect(await getPrisma().leagueChampionshipYearStanding.findMany({
      where: { leagueChampionshipYear: { leagueId: year.league.id } },
      select: { squadId: true, position: true, displayPosition: true, points: true },
    })).toEqual([{ squadId: squad.id, position: 1, displayPosition: '1', points: 0 }]);
    // The close queued the year in review in its own write (#2666); the run that held it open queued none.
    expect(await yearReviewJobs(year.league.id)).toEqual([{ payload: { leagueId: year.league.id, championshipYear: 2025 } }]);
  });

  it('reads a year with no contests as holding nothing, so it never closes', async () => {
    const year = await footballYear();

    await expect(integrationOwners().contests.contestYears.countOfYear(year.key, AFTER_SUPER_BOWL)).resolves.toEqual({ contestCount: 0, unfinishedContestCount: 0 });
    await expect(closer(AFTER_SUPER_BOWL).closeYear(year.key)).resolves.toBe(false);
  });

  it('ignores a draft that can never open, its event over, and never reopens a closed year or writes its standings twice', async () => {
    const year = await footballYear();
    await year.contest('Divisional pool', 'COMPLETED', year.divisional.seasonSlotId);
    await year.contest('Forgotten draft', 'DRAFT', year.superBowl.seasonSlotId);
    await getPrisma().sportEvent.update({ where: { id: year.superBowl.event.id }, data: { status: 'COMPLETED' } });

    await expect(integrationOwners().contests.contestYears.countOfYear(year.key, AFTER_SUPER_BOWL)).resolves.toEqual({ contestCount: 1, unfinishedContestCount: 0 });
    await expect(closer(AFTER_SUPER_BOWL).closeYear(year.key)).resolves.toBe(true);
    const squad = await getPrisma().squad.create({ data: { leagueId: year.league.id, name: 'Late', createdBy: await commissionerOf(year.league.id) } });
    await expect(integrationOwners().championship.leagueChampionshipYears.close(year.key, new Date('2026-03-01T12:00:00.000Z'), { ...emptyYearRecord(), standings: [{ squadId: squad.id, position: 1, displayPosition: '1', points: 10, placeCounts: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0], played: 1 }] }, [])).resolves.toBe(false);
    expect(await closedYearRows(year.league.id)).toEqual([{ championshipYear: 2025, closedAt: AFTER_SUPER_BOWL, ...CLOSED_ON_DEFAULTS }]);
    expect(await getPrisma().leagueChampionshipYearStanding.count({ where: { squadId: squad.id } })).toBe(0);
  });

  it('holds a year open while a cup of it has not crowned, every contest final, and closes it once the cup crowns (#2036)', async () => {
    const year = await footballYear();
    await year.contest('Divisional pool', 'COMPLETED', year.divisional.seasonSlotId);
    const cup = await getPrisma().cup.create({
      data: { leagueId: year.league.id, sportLeagueId: year.sportLeague.id, sportLeagueSeasonId: year.sportLeagueSeasonId, cupDefinitionId: await ensureSeasonCupDefinition(year.sportLeague.id, getPrisma()) },
    });
    const { contests, cups } = integrationOwners();

    await expect(contests.contestYears.countOfYear(year.key, AFTER_SUPER_BOWL)).resolves.toMatchObject({ unfinishedContestCount: 0 });
    await expect(cups.cups.countOpenByLeagueYear(year.league.id, 2025)).resolves.toBe(1);
    await expect(closer(AFTER_SUPER_BOWL).closeYear(year.key)).resolves.toBe(false);
    await getPrisma().cup.update({ where: { id: cup.id }, data: { status: 'CROWNED', crownedAt: AFTER_SUPER_BOWL, crownedPointsProfileId: STANDARD_PROFILE.id, crownedChampionshipYear: 2025, crownedSportLeagueName: 'Fixture League', crownedNameKind: 'SEASON' } });
    await expect(closer(AFTER_SUPER_BOWL).closeYear(year.key)).resolves.toBe(true);
  });
});

describe('the year-end jobs run twice (#2811)', () => {
  const AFTER_SUPER_BOWL = new Date('2026-02-10T12:00:00.000Z');

  describe('CLOSE_LEAGUE_CHAMPIONSHIP_YEAR job', () => {
    it('[run-twice] a second close of a closed year writes no standing again and queues no second year in review', async () => {
      const year = await footballYear();
      await getPrisma().squad.create({ data: { leagueId: year.league.id, name: 'Falcons', createdBy: await commissionerOf(year.league.id) } });
      await year.contest('Super Bowl pool', 'COMPLETED', year.superBowl.seasonSlotId);
      await expect(closer(AFTER_SUPER_BOWL).closeJobYear(year.key)).resolves.toEqual({ changedCount: 1 });

      await expect(expectSecondRunWritesNothing(() => closer(AFTER_SUPER_BOWL).closeJobYear(year.key))).resolves.toEqual({ changedCount: 0 });
    });
  });

  describe('YEAR_IN_REVIEW_EMAILS job', () => {
    it('[run-twice] queued again after it sent the closed year\'s review, it sends no second email', async () => {
      const year = await footballYear();
      await getPrisma().squad.create({ data: { leagueId: year.league.id, name: 'Ravens', createdBy: await commissionerOf(year.league.id) } });
      await year.contest('Super Bowl pool', 'COMPLETED', year.superBowl.seasonSlotId);
      await closer(AFTER_SUPER_BOWL).closeJobYear(year.key);
      await deliverQueuedIntegrationEmail();

      await expectJobQueuedAgainWritesNothing(BackgroundJobType.YEAR_IN_REVIEW_EMAILS, { sportLeagueId: null, payload: { path: ['leagueId'], equals: year.league.id } });
    });
  });
});

describe('the hourly championship year check against Postgres (#2666)', () => {
  // A year of its own, so the check reads only this file's Seasons and contests.
  const YEAR = 2087;
  const DIVISIONAL_ENDS = new Date('2088-01-18T03:00:00.000Z');
  const SUPER_BOWL_ENDS = new Date('2088-02-09T03:30:00.000Z');
  const AFTER_SETTLE = new Date('2088-02-12T00:00:00.000Z');

  // The years are global rows no test cleanup removes, so a run settled earlier must not leave this one's years settled.
  beforeEach(async () => {
    await reopenChampionshipYears(getPrisma(), [YEAR - 1, YEAR, YEAR + 1, YEAR + 2, YEAR + 3, YEAR + 4]);
  });

  // The CHECK_CHAMPIONSHIP_YEAR job's check of one year, as if run at `now`.
  // One year's check, as if run at `now`, ended as the runner ends it: the year ends it answers are queued.
  const check = (now: Date) => {
    const { queue } = integrationBackgroundJobs(getAppPrisma());
    const service = new ChampionshipYearCheck({
      years: integrationOwners().championship.championshipYears,
      settleSeasons: integrationAdapters().settleSeasons,
      contestYears: integrationOwners().contests.contestYears,
      jobs: queue,
      findings: integrationSyncFindings(getAppPrisma()),
      now: () => now,
    });
    return calledVia({
      checkJobYear: async (payload: { championshipYear: number }) => endOfAnswer(await service.checkJobYear(payload), (requests) => queue.enqueueAll(requests)),
      checkYear: async (year: number) => {
        const checked = await asWriteRoute(() => service.checkYear(year));
        if ('jobs' in checked) await queue.enqueueAll(checked.jobs);
        return checked;
      },
    }, viaJobHandler);
  };
  // The hourly check, as if run at `now`: it only queues each due year's check job.
  const sweep = (now: Date) => runnableSweep((sweeps) => new ChampionshipYearSettleScheduler({ intervalMs: TEST_TUNING.checkEvery.housekeepingMs, sweeps,
    unitOfWork: passThroughUnitOfWork,
    years: integrationOwners().championship.championshipYears,
    settleSeasons: integrationAdapters().settleSeasons,
    jobs: scheduleDoorOf(integrationBackgroundJobs(getAppPrisma()).queue, JobSchedule.CHAMPIONSHIP_YEAR_CHECK),
    jobLock: { runExclusive: async (_key, work) => { await work(); return true; } },
    now: () => now,
  }));

  async function datedYear(championshipYear = YEAR) {
    return footballYear(championshipYear, { divisional: DIVISIONAL_ENDS, superBowl: SUPER_BOWL_ENDS });
  }

  it('reads each Season of the year with its real slots grouped, and keeps the year undated while a real slot has no end', async () => {
    // A year of this test's own: its undated slot would hold the next test's year open.
    const year = await datedYear(YEAR - 1);
    const repo = integrationAdapters().settleSeasons;

    const yearSeasons = async (sportLeagueId: string) => (await repo.readSettleSeasons([YEAR - 1])).get(YEAR - 1)?.filter((season) => season.sportLeagueId === sportLeagueId);
    const seasons = await yearSeasons(year.sportLeague.id);
    // Nothing asked, nothing read.
    expect(await repo.readSettleSeasons([])).toEqual(new Map());
    // The fixture's sport league has no provider, so no correction window is added.
    expect(seasons).toEqual([{ sportLeagueId: year.sportLeague.id, sportLeagueSeasonId: year.sportLeagueSeasonId, slotCount: 2, datedSlotCount: 2, latestEndsAt: SUPER_BOWL_ENDS, statCorrectionHours: 0 }]);

    // A fed sport league adds its provider league's correction window; a Season whose slots are all
    // cancelled has none to play and counts none.
    const fed = await footballYear(YEAR - 1);
    const providerLeague = await getPrisma().providerLeague.findFirstOrThrow({ select: { id: true, statCorrectionHours: true } });
    const mapping = await getPrisma().sportLeagueProviderMapping.create({ data: { sportLeagueId: fed.sportLeague.id, providerLeagueId: providerLeague.id } });
    await selectSyncProvider(getPrisma(), fed.sportLeague.id, mapping.id);
    await setSlotStatusByHand(getPrisma(), [fed.divisional.seasonSlotId, fed.superBowl.seasonSlotId], SeasonSlotStatus.CANCELLED, fed.rootAdmin.user.id);
    expect(await yearSeasons(fed.sportLeague.id))
      .toEqual([{ sportLeagueId: fed.sportLeague.id, sportLeagueSeasonId: fed.sportLeagueSeasonId, slotCount: 0, datedSlotCount: 0, latestEndsAt: null, statCorrectionHours: providerLeague.statCorrectionHours }]);

    await testSlotIdIn(getPrisma(), year.sportLeague.id, year.sportLeagueSeasonId, new Date('2088-02-15T20:00:00.000Z'), null, false);
    await expect(check(AFTER_SETTLE).checkYear(YEAR - 1)).resolves.toMatchObject({ outcome: 'NOT_DUE' });
  });

  it("reads a Season whose last slot ends on a day only as ending at the end of that day in its league's time zone, so its correction window counts from there and not from 00:00 UTC (#3570)", async () => {
    const year = await footballYear(YEAR - 1);
    await getPrisma().sportLeague.update({ where: { id: year.sportLeague.id }, data: { timeZone: 'America/New_York' } });
    // The feed names the Super Bowl's last day, 9 February, and no time: it ends at New York's midnight, 05:00 UTC on the 10th.
    await dateSyncedSlot(getPrisma(), year.superBowl.seasonSlotId, { startsAt: new Date('2026-02-08T23:30:00Z'), endsAt: new Date('2026-02-09T00:00:00Z'), endsAtPrecision: StartPrecision.DATE });

    const seasons = (await integrationAdapters().settleSeasons.readSettleSeasons([YEAR - 1])).get(YEAR - 1)?.filter((season) => season.sportLeagueId === year.sportLeague.id);

    expect(seasons).toEqual([{ sportLeagueId: year.sportLeague.id, sportLeagueSeasonId: year.sportLeagueSeasonId, slotCount: 2, datedSlotCount: 2, latestEndsAt: new Date('2026-02-10T05:00:00Z'), statCorrectionHours: 0 }]);
  });

  it('[late-data] waits before the settle date, raises a finding past it while a contest is live, queues each league\'s year end once all are final, closes the league\'s year once however often its job runs, and settles the year once every league closed', async () => {
    const year = await datedYear();
    const live = await year.contest('Super Bowl pool', 'ACTIVE', year.superBowl.seasonSlotId);
    await year.contest('Forgotten draft', 'DRAFT', year.superBowl.seasonSlotId);
    await getPrisma().sportEvent.update({ where: { id: year.superBowl.event.id }, data: { status: 'COMPLETED' } });
    const waitingFindings = () => getPrisma().providerSyncFinding.findMany({
      where: { kind: 'CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST', sportLeagueId: year.sportLeague.id },
      select: { status: true },
    });

    await expect(check(new Date('2088-02-09T00:00:00.000Z')).checkYear(YEAR)).resolves.toMatchObject({ outcome: 'NOT_DUE' });

    await expect(check(AFTER_SETTLE).checkYear(YEAR)).resolves.toMatchObject({ outcome: 'WAITING_ON_CONTESTS' });
    expect(await waitingFindings()).toEqual([{ status: 'OPEN' }]);
    // The root admin's Championship years page names the live contest holding the year, never the draft that can never open.
    const rootAdmin = await createTestUser({ displayName: `Year Reader ${randomUUID().slice(0, 8)}`, isRootAdmin: true });
    const listed = (await getApp().inject({ method: 'GET', url: '/api/v1/championship-years/', headers: rootAdmin.headers })).json<ChampionshipYearAdminListResponse>();
    const league = await getPrisma().league.findUniqueOrThrow({ where: { id: year.league.id }, select: { name: true } });
    expect(listed.championshipYears.find((row) => row.year === YEAR)).toEqual({
      year: YEAR,
      status: 'OPEN',
      settlesAt: expect.any(String),
      settledAt: null,
      waitingOn: [{ contestId: live.id, name: live.name, status: 'ACTIVE', leagueId: year.league.id, leagueName: league.name }],
    });
    const member = await createTestUser({ displayName: `Year Non Admin ${randomUUID().slice(0, 8)}` });
    expect((await getApp().inject({ method: 'GET', url: '/api/v1/championship-years/', headers: member.headers })).statusCode).toBe(403);

    await getPrisma().contest.update({ where: { id: live.id }, data: { status: 'COMPLETED', settledAt: FINAL_AT } });
    await asWriteRoute(() => expect(check(AFTER_SETTLE).checkYear(YEAR)).resolves.toMatchObject({ outcome: 'CLOSING_LEAGUES' }));
    expect(await waitingFindings()).toEqual([{ status: 'RESOLVED' }]);
    expect(await getPrisma().backgroundJob.findMany({
      where: { dedupeKey: `CLOSE_LEAGUE_CHAMPIONSHIP_YEAR:${year.league.id}:${String(YEAR)}` },
      select: { type: true, payload: true },
    })).toEqual([{ type: 'CLOSE_LEAGUE_CHAMPIONSHIP_YEAR', payload: { leagueId: year.league.id, championshipYear: YEAR } }]);

    await expect(closer(AFTER_SETTLE).closeJobYear(year.key)).resolves.toEqual({ changedCount: 1 });
    await expect(expectSecondRunWritesNothing(() => closer(AFTER_SETTLE).closeJobYear(year.key))).resolves.toEqual({ changedCount: 0 });
    await expect(integrationOwners().contests.contestYears.findLeaguesToClose(YEAR)).resolves.toEqual([]);
    await expect(check(AFTER_SETTLE).checkYear(YEAR)).resolves.toMatchObject({ outcome: 'SETTLED' });
    expect(await getPrisma().championshipYear.findUniqueOrThrow({ where: { id: YEAR }, select: { status: true, settledAt: true } })).toEqual({ status: 'SETTLED', settledAt: AFTER_SETTLE });
  });

  it('[late-data] holds a fed league\'s year through its provider league\'s stat correction window after the last slot ends, then queues and closes the league\'s year once, and a second close writes nothing', async () => {
    // A year of this test's own, so the year settled above does not answer for it.
    const year = await datedYear(YEAR + 1);
    const providerLeague = await getPrisma().providerLeague.findFirstOrThrow({ where: { statCorrectionHours: { gt: 0 } }, select: { id: true, statCorrectionHours: true }, orderBy: { id: 'asc' } });
    const mapping = await getPrisma().sportLeagueProviderMapping.create({ data: { sportLeagueId: year.sportLeague.id, providerLeagueId: providerLeague.id } });
    await selectSyncProvider(getPrisma(), year.sportLeague.id, mapping.id);
    await year.contest('Super Bowl pool', 'COMPLETED', year.superBowl.seasonSlotId);
    await getPrisma().sportEvent.update({ where: { id: year.superBowl.event.id }, data: { status: 'COMPLETED' } });
    const windowCloses = SUPER_BOWL_ENDS.getTime() + providerLeague.statCorrectionHours * 60 * 60_000;
    const insideWindow = new Date(windowCloses - 60 * 60_000);
    const afterWindow = new Date(windowCloses + 60 * 60_000);
    const closeJobs = () => getPrisma().backgroundJob.count({ where: { dedupeKey: `CLOSE_LEAGUE_CHAMPIONSHIP_YEAR:${year.league.id}:${String(YEAR + 1)}` } });

    // Every contest is final and the last slot has ended, but a stat correction may still land.
    await expect(check(insideWindow).checkYear(YEAR + 1)).resolves.toMatchObject({ outcome: 'NOT_DUE' });
    await expect(closeJobs()).resolves.toBe(0);

    await asWriteRoute(() => expect(check(afterWindow).checkYear(YEAR + 1)).resolves.toMatchObject({ outcome: 'CLOSING_LEAGUES' }));
    await expect(asJobUnit(() => check(afterWindow).checkYear(YEAR + 1))).resolves.toMatchObject({ outcome: 'CLOSING_LEAGUES' });
    await expect(closeJobs()).resolves.toBe(1);

    await expect(closer(afterWindow).closeJobYear(year.key)).resolves.toEqual({ changedCount: 1 });
    await expect(expectSecondRunWritesNothing(() => closer(afterWindow).closeJobYear(year.key))).resolves.toEqual({ changedCount: 0 });
  });

  it('the hourly check only queues one CHECK_CHAMPIONSHIP_YEAR job per year past its settle date, held to one waiting per year, and writes nothing else', async () => {
    await datedYear(YEAR + 3);
    const checkJobs = () => getPrisma().backgroundJob.findMany({ where: { dedupeKey: `CHECK_CHAMPIONSHIP_YEAR:${String(YEAR + 3)}` }, select: { type: true, payload: true, status: true } });
    await getPrisma().backgroundJob.deleteMany({ where: { dedupeKey: `CHECK_CHAMPIONSHIP_YEAR:${String(YEAR + 3)}` } });

    // Before the settle date the check queues nothing for the year.
    await expect(sweep(new Date('2088-02-09T00:00:00.000Z')).checkYears()).resolves.not.toContain(YEAR + 3);
    await expect(checkJobs()).resolves.toEqual([]);

    // Past it, only job rows are added: no finding, no year end, no settled year.
    const due = await asWriteRoute(() => expectSecondRunWritesNothing(() => sweep(AFTER_SETTLE).checkYears(), { addsOnly: { background_jobs: 'the check queues one check job per due year' } }));
    expect(due).toContain(YEAR + 3);
    await expect(checkJobs()).resolves.toEqual([{ type: 'CHECK_CHAMPIONSHIP_YEAR', payload: { championshipYear: YEAR + 3 }, status: 'QUEUED' }]);
    // An hour later, the year's job still waiting, the check queues no second one.
    await asJobUnit(() => sweep(AFTER_SETTLE).checkYears());
    await expect(checkJobs()).resolves.toHaveLength(1);
    await getPrisma().backgroundJob.deleteMany({ where: { dedupeKey: `CHECK_CHAMPIONSHIP_YEAR:${String(YEAR + 3)}` } });
  });

  it('resolves the waiting findings of every sport league of the year no longer holding it in one statement, however many leagues', async () => {
    const leagues = [await datedYear(YEAR + 4), await datedYear(YEAR + 4), await datedYear(YEAR + 4)];
    await leagues[0].contest('Live pool', 'ACTIVE', leagues[0].superBowl.seasonSlotId);
    await integrationSyncFindings(getAppPrisma()).raise(leagues.map((year) => ({
      kind: ProviderSyncFindingKind.CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: year.sportLeague.id, sportEventId: null, providerId: null, providerValue: null, providerValueName: null,
    })));

    const { result, statements } = await recordStatements(() => check(AFTER_SETTLE).checkYear(YEAR + 4));

    expect(result).toEqual({ outcome: 'WAITING_ON_CONTESTS', changedCount: 1 });
    expect(statementsOn(statements, StatementVerb.UPDATE, 'provider_sync_findings').filter((statement) => statement.sql.includes('"status"'))).toHaveLength(1);
    const findings = await getPrisma().providerSyncFinding.findMany({
      where: { kind: 'CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST', sportLeagueId: { in: leagues.map((year) => year.sportLeague.id) } },
      select: { sportLeagueId: true, status: true },
    });
    expect(new Map(findings.map((finding) => [finding.sportLeagueId, finding.status]))).toEqual(new Map([
      [leagues[0].sportLeague.id, 'OPEN'],
      [leagues[1].sportLeague.id, 'RESOLVED'],
      [leagues[2].sportLeague.id, 'RESOLVED'],
    ]));
  });

  describe('CHECK_CHAMPIONSHIP_YEAR job', () => {
    it('[run-twice] run again while waiting it only sees its finding again, run again while its year end waits it queues no second one and leaves no row, and run again once settled it writes nothing and leaves no row', async () => {
      const year = await datedYear(YEAR + 2);
      const live = await year.contest('Super Bowl pool', 'ACTIVE', year.superBowl.seasonSlotId);

      await expect(check(AFTER_SETTLE).checkYear(YEAR + 2)).resolves.toEqual({ outcome: 'WAITING_ON_CONTESTS', changedCount: 1 });
      await expect(expectSecondRunWritesNothing(() => asJobUnit(() => check(AFTER_SETTLE).checkJobYear({ championshipYear: YEAR + 2 })), { ignoreColumns: FINDING_SEEN_AGAIN }))
        .resolves.toBe(DISCARD_BACKGROUND_JOB);

      await getPrisma().contest.update({ where: { id: live.id }, data: { status: 'COMPLETED', settledAt: FINAL_AT } });
      await asWriteRoute(() => expect(check(AFTER_SETTLE).checkJobYear({ championshipYear: YEAR + 2 })).resolves.toEqual({ changedCount: 2, result: { championshipYear: YEAR + 2, outcome: 'CLOSING_LEAGUES' } }));
      // The year end still waits: none is queued twice, and the run leaves no row.
      await expect(expectSecondRunWritesNothing(() => asJobUnit(() => check(AFTER_SETTLE).checkJobYear({ championshipYear: YEAR + 2 })))).resolves.toBe(DISCARD_BACKGROUND_JOB);

      await asJobUnit(() => closer(AFTER_SETTLE).closeJobYear(year.key));
      await expect(asJobUnit(() => check(AFTER_SETTLE).checkJobYear({ championshipYear: YEAR + 2 }))).resolves.toEqual({ changedCount: 1, result: { championshipYear: YEAR + 2, outcome: 'SETTLED' } });
      await expect(expectSecondRunWritesNothing(() => asJobUnit(() => check(AFTER_SETTLE).checkJobYear({ championshipYear: YEAR + 2 })))).resolves.toBe(DISCARD_BACKGROUND_JOB);
    });
  });

  it('[leaves-others] PrismaChampionshipYearRepository.settle and startClosing (PrismaChampionshipYearRepository.moveStatus) move a year OPEN, CLOSING, SETTLED one step at a time and never back, leaving another open year open', async () => {
    const repo = integrationOwners().championship.championshipYears;
    await footballYear(YEAR + 1);
    await footballYear(YEAR + 2);
    const rowOf = (year: number) => getPrisma().championshipYear.findUniqueOrThrow({ where: { id: year }, select: { status: true, settledAt: true } });

    // An OPEN year is not settled straight away: its leagues copy it while it is CLOSING.
    await expect(asJobUnit(() => repo.settle(YEAR + 1, AFTER_SETTLE))).resolves.toBe(false);
    await expect(asJobUnit(() => repo.startClosing(YEAR + 1))).resolves.toBe(true);
    await expect(asJobUnit(() => repo.startClosing(YEAR + 1))).resolves.toBe(false);
    expect(await rowOf(YEAR + 1)).toEqual({ status: 'CLOSING', settledAt: null });
    // The hourly check still reads a CLOSING year, until every league has closed it.
    await expect(repo.findUnsettledYears()).resolves.toEqual(expect.arrayContaining([YEAR + 1, YEAR + 2]));

    await expect(asJobUnit(() => repo.settle(YEAR + 1, AFTER_SETTLE))).resolves.toBe(true);
    await expect(asJobUnit(() => repo.settle(YEAR + 1, new Date('2088-03-01T00:00:00.000Z')))).resolves.toBe(false);
    await expect(asJobUnit(() => repo.startClosing(YEAR + 1))).resolves.toBe(false);
    expect(await rowOf(YEAR + 1)).toEqual({ status: 'SETTLED', settledAt: AFTER_SETTLE });
    await expect(repo.findUnsettledYears()).resolves.not.toContain(YEAR + 1);
    expect(await rowOf(YEAR + 2)).toEqual({ status: 'OPEN', settledAt: null });
  });

  it('[of-an-event] [of-a-season-slot] [of-a-season] PrismaChampionshipYearRepository.isFrozen and FrozenPlaces answer one event\'s, slot\'s and Season\'s year alike: not while it is OPEN, frozen once CLOSING or SETTLED, never for another year or a place that is gone', async () => {
    const repo = integrationOwners().championship.championshipYears;
    const event = { id: await seedEvent({ championshipYear: YEAR + 4 }) };
    const { sportLeagueSeasonId } = await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: event.id }, select: { sportLeagueSeasonId: true } });
    const { sportLeagueSeasonCompetitionSlotId: seasonSlotId } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    const other = await footballYear(YEAR + 3);
    const gone = randomUUID();
    const answers = async () => {
      const places = await integrationAdapters().frozenPlaces.findFrozenPlaces({ sportEventIds: [event.id, gone], seasonSlotIds: [seasonSlotId, other.superBowl.seasonSlotId], sportLeagueSeasonIds: [sportLeagueSeasonId, other.sportLeagueSeasonId] });
      return {
        one: [await repo.isFrozen({ sportEventId: event.id }), await repo.isFrozen({ seasonSlotId }), await repo.isFrozen({ sportLeagueSeasonId })],
        others: [await repo.isFrozen({ sportEventId: gone }), await repo.isFrozen({ seasonSlotId: other.superBowl.seasonSlotId }), await repo.isFrozen({ sportLeagueSeasonId: other.sportLeagueSeasonId })],
        together: [[...places.sportEventIds], [...places.seasonSlotIds], [...places.sportLeagueSeasonIds]],
      };
    };
    const frozen = { one: [true, true, true], others: [false, false, false], together: [[event.id], [seasonSlotId], [sportLeagueSeasonId]] };

    const open = await answers();
    const year = await beginClosingYearOf(getPrisma(), event.id);
    const closing = await answers();
    await asJobUnit(() => repo.settle(year, AFTER_SETTLE));
    const settled = await answers();

    expect(open).toEqual({ one: [false, false, false], others: [false, false, false], together: [[], [], []] });
    expect([closing, settled]).toEqual([frozen, frozen]);
    await expect(integrationAdapters().frozenPlaces.findFrozenPlaces({ sportEventIds: [], seasonSlotIds: [], sportLeagueSeasonIds: [] })).resolves.toEqual({ sportEventIds: new Set(), seasonSlotIds: new Set(), sportLeagueSeasonIds: new Set() });
  });
});

describe('the championship calendar\'s reads against Postgres (#2021)', () => {
  const BEFORE_SUPER_BOWL = new Date('2026-01-20T12:00:00.000Z');

  /** What the calendar is worked out from, each owner asked as `ChampionshipCalendarService` asks it. */
  async function calendarInput(leagueId: string, now: Date): Promise<ChampionshipCalendarInput> {
    const { championship, contests, sportCatalog } = integrationOwners();
    const closedYears = await championship.closedYears.findYearNumbers(leagueId);
    const seasons = await contests.contestYears.findOpenYearSeasons(leagueId, closedYears, now);
    return {
      openContestYears: [...new Set(seasons.map((row) => row.championshipYear))],
      unfinishedContests: await contests.contestYears.findUnfinished(leagueId, closedYears, now),
      closedYears,
      unfinishedSlots: await sportCatalog.championshipSeasons.findLastUnfinishedSlots({ leagueId, sportLeagueSeasonIds: seasons.map((row) => row.sportLeagueSeasonId), closedYears }, now),
      currentSeasonYears: await sportCatalog.championshipSeasons.findCurrentYears(),
    };
  }

  it('reads the league\'s contest years with the live one marked and its unfinished contests named, its closed years, and only the open year\'s slots still to play', async () => {
    const year = await footballYear();
    await year.finish(year.divisional.seasonSlotId);
    const live = await year.contest('Super Bowl pool', 'ACTIVE', year.superBowl.seasonSlotId);
    const done = await year.contest('Divisional pool', 'COMPLETED', year.divisional.seasonSlotId);
    await getPrisma().leagueChampionshipYear.create({ data: { leagueId: year.league.id, championshipYear: 2023, closedAt: new Date('2024-02-12T12:00:00.000Z'), ...CLOSED_YEAR_ROW } });

    const input = await calendarInput(year.league.id, BEFORE_SUPER_BOWL);

    expect(input.openContestYears).toEqual([2025]);
    expect(input.unfinishedContests).toEqual([{ id: live.id, name: live.name, championshipYear: 2025, status: 'ACTIVE' }]);
    expect(input.unfinishedContests.map((contest) => contest.id)).not.toContain(done.id);
    expect(input.closedYears).toEqual([2023]);
    expect(input.unfinishedSlots).toEqual([expect.objectContaining({ championshipYear: 2025, sportLeagueId: year.sportLeague.id, startsAt: expect.any(Date) })]);
    expect(input.currentSeasonYears.every((value) => Number.isInteger(value))).toBe(true);
  });

  it('ends a slot known by its day alone when that day ends in its sport league\'s time zone and names the day, by its start when it has no end, and names no day for a timed one (#4073)', async () => {
    const year = await footballYear();
    const prisma = getPrisma();
    await prisma.sportLeague.update({ where: { id: year.sportLeague.id }, data: { timeZone: 'America/New_York' } });
    await year.contest('Super Bowl pool', 'ACTIVE', year.superBowl.seasonSlotId);
    const day = new Date('2026-02-08T00:00:00.000Z');
    const read = async (dates: { startsAt: Date; startsAtPrecision: StartPrecision; endsAt: Date | null; endsAtPrecision: StartPrecision | null }) => {
      await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: year.superBowl.seasonSlotId }, data: dates });
      const { unfinishedSlots } = await calendarInput(year.league.id, BEFORE_SUPER_BOWL);
      return unfinishedSlots.filter((slot) => slot.id === year.superBowl.seasonSlotId).map(({ startsAt, endsAt, lastDay }) => [startsAt?.toISOString(), endsAt?.toISOString(), lastDay]);
    };

    expect(await read({ startsAt: day, startsAtPrecision: StartPrecision.DATE, endsAt: day, endsAtPrecision: StartPrecision.DATE })).toEqual([['2026-02-08T05:00:00.000Z', '2026-02-09T05:00:00.000Z', '2026-02-08']]);
    expect(await read({ startsAt: day, startsAtPrecision: StartPrecision.DATE, endsAt: null, endsAtPrecision: null })).toEqual([['2026-02-08T05:00:00.000Z', undefined, '2026-02-08']]);
    const [kickoff, over] = [new Date('2026-02-08T23:30:00.000Z'), new Date('2026-02-09T03:30:00.000Z')];
    expect(await read({ startsAt: kickoff, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: over, endsAtPrecision: StartPrecision.DATE_TIME })).toEqual([[kickoff.toISOString(), over.toISOString(), null]]);
  });

  it('lists the sport league whose last day ends first ahead, when two leagues in different time zones end on days the stored dates put the other way (#4073)', async () => {
    const year = await footballYear();
    const prisma = getPrisma();
    const far = await footballYear();
    await prisma.sportLeague.update({ where: { id: year.sportLeague.id }, data: { timeZone: 'America/Los_Angeles' } });
    await year.contest('Super Bowl pool', 'ACTIVE', year.superBowl.seasonSlotId);
    await prisma.contest.create({ data: { leagueId: year.league.id, sportLeagueSeasonId: far.sportLeagueSeasonId, championshipYear: 2025, name: 'Far pool', status: 'ACTIVE', contestType: 'TIERED', seasonSlots: { create: { sportLeagueSeasonCompetitionSlotId: far.superBowl.seasonSlotId } } } });
    // The first league's day ends at 08:00 UTC on the 9th; the second's play is over at 03:30.
    await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: year.superBowl.seasonSlotId }, data: { startsAt: new Date('2026-02-08T00:00:00.000Z'), startsAtPrecision: StartPrecision.DATE, endsAt: new Date('2026-02-08T00:00:00.000Z'), endsAtPrecision: StartPrecision.DATE } });
    await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: far.superBowl.seasonSlotId }, data: { endsAt: new Date('2026-02-09T03:30:00.000Z'), endsAtPrecision: StartPrecision.DATE_TIME } });

    const input = await calendarInput(year.league.id, BEFORE_SUPER_BOWL);

    expect(championshipCalendar(input).years[0]?.closesAfter.map((slot) => slot.sportLeagueId)).toEqual([far.sportLeague.id, year.sportLeague.id]);
  });

  it('reads the current championship year of every active sport league that has a current Season, and none for an active league with none yet', async () => {
    const year = await footballYear();
    const prisma = getPrisma();
    // An active league with no Season yet, so none is current.
    const sport = await prisma.sport.findUniqueOrThrow({ where: { sport: Sport.FOOTBALL }, select: { id: true, sport: true } });
    await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Year Close League ${randomUUID().slice(0, 8)} unseasoned`, isActive: true } });
    const active = await prisma.sportLeague.findMany({ where: { isActive: true }, select: { currentSeason: { select: { championshipYear: true } } } });

    const input = await calendarInput(year.league.id, BEFORE_SUPER_BOWL);

    expect(active.some((league) => league.currentSeason === null)).toBe(true);
    const byYear = (left: number, right: number) => left - right;
    expect([...input.currentSeasonYears].sort(byYear)).toEqual(active.flatMap((league) => (league.currentSeason === null ? [] : [league.currentSeason.championshipYear])).filter((value, index, all) => all.indexOf(value) === index).sort(byYear));
  });

  it('reads of a Season with slots to play in two competitions only the last competition\'s, then the earlier one\'s once the last has none', async () => {
    const year = await footballYear();
    const prisma = getPrisma();
    await year.contest('Pool', 'ACTIVE', year.superBowl.seasonSlotId);
    // The Season's own competition is its first; a final is added after it.
    const first = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: year.superBowl.seasonSlotId }, select: { seasonCompetition: { select: { competition: { select: { orderIndex: true, sportLeaguePhaseId: true, leaguePhase: true, eventGrouping: true, fieldSource: true } } } } } });
    const { orderIndex, sportLeaguePhaseId, ...kind } = first.seasonCompetition.competition;
    const competition = await prisma.sportLeagueCompetition.create({ data: { sportLeagueId: year.sportLeague.id, sportLeaguePhaseId, code: 'LAST_ROUND', name: 'Last round', orderIndex: orderIndex + 1, ...kind } });
    const seasonCompetition = await prisma.sportLeagueSeasonCompetition.create({ data: { sportLeagueId: year.sportLeague.id, sportLeagueSeasonId: year.sportLeagueSeasonId, sportLeaguePhaseId, sportLeagueCompetitionId: competition.id } });
    await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: year.superBowl.seasonSlotId }, data: { sportLeagueSeasonCompetitionId: seasonCompetition.id } });
    const slotIds = async () => (await calendarInput(year.league.id, BEFORE_SUPER_BOWL)).unfinishedSlots.map((slot) => slot.id);

    expect(await slotIds()).toEqual([year.superBowl.seasonSlotId]);
    await setSlotStatusByHand(prisma, [year.superBowl.seasonSlotId], SeasonSlotStatus.COMPLETED, year.rootAdmin.user.id);
    expect(await slotIds()).toEqual([year.divisional.seasonSlotId]);
  });

  it('reads of a Season\'s last competition only its latest unfinished week, then only the later kind of slot once it has one, so a long season\'s schedule is never loaded', async () => {
    const year = await footballYear();
    const prisma = getPrisma();
    await year.contest('Pool', 'ACTIVE', year.superBowl.seasonSlotId);
    const { seasonCompetition: { competition: { orderIndex, sportLeaguePhaseId, ...kind } }, definition } = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({
      where: { id: year.superBowl.seasonSlotId },
      select: {
        seasonCompetition: { select: { competition: { select: { orderIndex: true, sportLeaguePhaseId: true, leaguePhase: true, eventGrouping: true, fieldSource: true } } } },
        definition: { select: { awardsTrophy: true, isNeutralSite: true, seriesFormat: true, seriesGames: true, pairing: true, matchFormat: true, canEndTied: true } },
      },
    });
    const place = { sportLeagueId: year.sportLeague.id, sportLeagueSeasonId: year.sportLeagueSeasonId };
    const competition = await prisma.sportLeagueCompetition.create({ data: { sportLeagueId: year.sportLeague.id, sportLeaguePhaseId, code: 'LAST_ROUND', name: 'Last round', orderIndex: orderIndex + 1, ...kind } });
    const seasonCompetition = await prisma.sportLeagueSeasonCompetition.create({ data: { ...place, sportLeaguePhaseId, sportLeagueCompetitionId: competition.id } });
    const slot = async (key: string, slotKind: SlotKind, weekNumber: number | null) => {
      const { id: sportLeagueCompetitionSlotId } = await prisma.sportLeagueCompetitionSlot.create({ data: { sportLeagueId: year.sportLeague.id, sportLeagueCompetitionId: competition.id, key, slotKind, weekNumber, squaresEligible: false, ...definition } });
      return (await prisma.sportLeagueSeasonCompetitionSlot.create({ data: { ...place, sportLeagueSeasonCompetitionId: seasonCompetition.id, sportLeagueCompetitionSlotId, seriesFormat: definition.seriesFormat, seriesGames: definition.seriesGames, pairing: definition.pairing } })).id;
    };
    const read = async () => (await calendarInput(year.league.id, BEFORE_SUPER_BOWL)).unfinishedSlots.map((row) => [row.id, row.slotKind, row.weekNumber]);

    const tenth = await slot('WEEK_10', SlotKind.WEEK, 10);
    await slot('WEEK_9', SlotKind.WEEK, 9);
    expect(await read()).toEqual([[tenth, SlotKind.WEEK, 10]]);

    // The answer is the same however much is read, so the statement says it: one slot a Season,
    // picked by the database, beside the read of the slots at that place.
    const { statements } = await recordStatements(read);
    const lastPlaces = statementsOn(statements, StatementVerb.SELECT, 'sport_league_seasons').map(({ sql }) => sql).filter((sql) => sql.includes('"week_number"'));
    expect(lastPlaces).toHaveLength(1);
    expect(lastPlaces[0]).toMatch(/LATERAL[^]*"week_number"\s*DESC NULLS LAST LIMIT/);

    await slot('SEMIFINAL', SlotKind.SEMIFINAL, null);
    const final = await slot('FINAL', SlotKind.FINAL, null);
    expect(await read()).toEqual([[final, SlotKind.FINAL, null]]);
  });

  it('ContestYearReader.findOpenYearStatuses answers each open year with a contest once a status it has one in, not a closed year\'s, and no draft that can never open', async () => {
    const year = await footballYear();
    const prisma = getPrisma();
    const draft = await year.contest('Too late', 'DRAFT', year.superBowl.seasonSlotId);
    await prisma.sportEvent.update({ where: { id: year.superBowl.event.id }, data: { status: 'COMPLETED' } });
    const statuses = () => integrationOwners().contests.contestYears.findOpenYearStatuses(year.league.id, [2023], BEFORE_SUPER_BOWL);
    expect(await statuses()).toEqual([]);

    await prisma.contest.update({ where: { id: draft.id }, data: { status: 'ACTIVE' } });
    await year.contest('Divisional pool', 'COMPLETED', year.divisional.seasonSlotId);
    await prisma.contest.create({ data: { leagueId: year.league.id, ...(await anySeason(prisma, 2027)), name: 'Next year', status: 'OPEN', contestType: 'TIERED' } });
    // A final contest of a year the league has closed is in none of the open years.
    await prisma.contest.create({ data: { leagueId: year.league.id, ...(await anySeason(prisma, 2023)), name: 'Closed year', status: 'COMPLETED', settledAt: FINAL_AT, contestType: 'TIERED' } });

    const byYear = (left: { championshipYear: number; status: string }, right: { championshipYear: number; status: string }) => left.championshipYear - right.championshipYear || left.status.localeCompare(right.status);
    expect([...await statuses()].sort(byYear)).toEqual([
      { championshipYear: 2025, status: 'ACTIVE' }, { championshipYear: 2025, status: 'COMPLETED' }, { championshipYear: 2027, status: 'OPEN' },
    ]);
  });

  it('reads the league\'s finished contests only grouped by year, never row by row, however many years of them it has', async () => {
    const year = await footballYear();
    await year.contest('Divisional pool', 'COMPLETED', year.divisional.seasonSlotId);
    await year.contest('Super Bowl pool', 'ACTIVE', year.superBowl.seasonSlotId);

    const { result, statements } = await recordStatements(() => calendarInput(year.league.id, BEFORE_SUPER_BOWL));

    expect(result.openContestYears).toEqual([2025]);
    const contestReads = statementsOn(statements, StatementVerb.SELECT, 'contests').map((statement) => statement.sql);
    expect(contestReads).toHaveLength(2);
    expect(contestReads.filter((sql) => sql.includes('GROUP BY'))).toHaveLength(1);
    expect(contestReads.filter((sql) => !sql.includes('GROUP BY')).every((sql) => sql.includes('"status" <> '))).toBe(true);
  });

  it('reads no slots for a year the league has closed, and none for a league with no contests', async () => {
    const year = await footballYear();
    await year.contest('Divisional pool', 'COMPLETED', year.divisional.seasonSlotId);
    await getPrisma().leagueChampionshipYear.create({ data: { leagueId: year.league.id, championshipYear: 2025, closedAt: BEFORE_SUPER_BOWL, ...CLOSED_YEAR_ROW } });

    expect((await calendarInput(year.league.id, BEFORE_SUPER_BOWL)).unfinishedSlots).toEqual([]);
    const empty = await getPrisma().league.create({ data: { cupName: 'Empty Cup', leagueCode: `EMP${randomUUID().slice(0, 8).toUpperCase()}`, name: 'Empty League' } });
    await expect(calendarInput(empty.id, BEFORE_SUPER_BOWL)).resolves.toEqual(expect.objectContaining({ openContestYears: [], unfinishedContests: [], closedYears: [], unfinishedSlots: [] }));
  });
});
