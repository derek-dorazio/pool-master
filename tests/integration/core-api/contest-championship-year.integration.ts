/**
 * A contest's championship year (#2021) in real Postgres: the year close and the championship
 * calendar's reads, and the key that holds a contest's year to its Season's. No mocks.
 */
import { beforeEach, expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { BackgroundJobType, ProviderSyncFindingKind, ProviderSyncFindingSeverity, SeasonSlotStatus, Sport } from '@poolmaster/shared/domain';
import type { ChampionshipYearAdminListResponse } from '@poolmaster/shared/dto';
import { PrismaChampionshipYearRepository, PrismaLeagueChampionshipYearRepository } from '../../../packages/core-api/src/adapters';
import { ChampionshipYearSettleScheduler } from '../../../packages/core-api/src/modules/championship/year-settle-service';
import { ChampionshipYearCheck } from '../../../packages/core-api/src/modules/championship/year-check-service';
import { DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { ChampionshipYearCloseService } from '../../../packages/core-api/src/modules/championship/year-close-service';
import { createChampionshipService } from '../../../packages/core-api/src/modules/championship/wiring';
import { SeasonCompetitionRefreshOf } from '../../../packages/core-api/src/modules/events/season-competition-status-job-requests';
import { cleanupTestData, createTestUser, deliverQueuedIntegrationEmail, ensureSeasonCupDefinition, getApp, getAppPrisma, getPrisma, integrationBackgroundJobs, integrationSeasonCompetitionStatuses, integrationSyncFindings, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { fixtureSeasonId } from '../../support/event-edition';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';
import { testSlotIdIn } from '../../support/test-slots';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { anySeasonId } from '../../support/contest-rows';
import { StatementVerb, recordStatements, statementsOn } from '../statement-log';
import { testDomainEvents } from '../../support/domain-events';
import { CLOSED_ON_DEFAULTS, STANDARD_PROFILE, TOP_TEN_PROFILE } from '../../support/points-profiles';
import { FINDING_SEEN_AGAIN, expectJobQueuedAgainWritesNothing, expectSecondRunWritesNothing } from '../run-twice';
import { createSlottedEvent } from '../../support/slotted-events';
import { runnableSweep } from '../../support/runnable-sweep';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import { endOfAnswer } from '../../support/job-answers';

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
    data: { leagueId: league.id, sportLeagueSeasonId, championshipYear, name: `Playoffs ${suffix}`, status: 'COMPLETED', contestType: 'TIERED' },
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
      leagueId: league.id, sportLeagueSeasonId, championshipYear, name: `${name} ${suffix}`, status, contestType: 'TIERED',
      seasonSlots: { create: { sportLeagueSeasonCompetitionSlotId: seasonSlotId } },
    },
  });
  // The slot statuses bubble up as their jobs carry them (#2158): every competition of the Season,
  // then every phase, through the one writer of both.
  const bubble = async () => {
    const statuses = integrationSeasonCompetitionStatuses(getAppPrisma());
    const competitions = await prisma.sportLeagueSeasonCompetition.findMany({ where: { sportLeagueSeasonId }, select: { id: true } });
    for (const competition of competitions) {
      await statuses.refreshCompetitions({ of: SeasonCompetitionRefreshOf.COMPETITION, sportLeagueId: sportLeague.id, seasonCompetitionId: competition.id });
    }
    const phases = await prisma.sportLeagueSeasonPhase.findMany({ where: { sportLeagueSeasonId }, select: { id: true } });
    for (const phase of phases) {
      await statuses.refreshPhase(phase.id);
    }
  };
  const finish = async (seasonSlotId: string) => {
    await setSlotStatusByHand(prisma, [seasonSlotId], SeasonSlotStatus.COMPLETED, rootAdmin.user.id);
    await bubble();
  };
  return { rootAdmin, league, sportLeague, sportLeagueSeasonId, divisional, superBowl, contest, finish, bubble, key: { leagueId: league.id, championshipYear } };
}

const closer = (now: Date) => new ChampionshipYearCloseService({
  years: new PrismaLeagueChampionshipYearRepository(getAppPrisma()),
  standings: createChampionshipService(getAppPrisma()),
  domainEvents: testDomainEvents({ queue: integrationBackgroundJobs().queue }),
  now: () => now,
});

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

    await getPrisma().contest.update({ where: { id: live.id }, data: { status: 'COMPLETED' } });
    await expect(closer(AFTER_SUPER_BOWL).closeJobYear(year.key)).resolves.toEqual({ changedCount: 1 });
    expect(await new PrismaLeagueChampionshipYearRepository(getAppPrisma()).findClosedYears(year.league.id)).toEqual([{ championshipYear: 2025, closedAt: AFTER_SUPER_BOWL, ...CLOSED_ON_DEFAULTS, standings: [{ squadId: squad.id, position: 1, displayPosition: '1', points: 0 }] }]);
    expect(await getPrisma().leagueChampionshipYearStanding.findMany({
      where: { leagueChampionshipYear: { leagueId: year.league.id } },
      select: { squadId: true, position: true, displayPosition: true, points: true },
    })).toEqual([{ squadId: squad.id, position: 1, displayPosition: '1', points: 0 }]);
    // The close queued the year in review in its own write (#2666); the run that held it open queued none.
    expect(await yearReviewJobs(year.league.id)).toEqual([{ payload: { leagueId: year.league.id, championshipYear: 2025 } }]);
  });

  it('reads a year with no contests as holding nothing, so it never closes', async () => {
    const year = await footballYear();
    const repo = new PrismaLeagueChampionshipYearRepository(getAppPrisma());

    await expect(repo.readYearState(year.key, AFTER_SUPER_BOWL)).resolves.toEqual({ contestCount: 0, unfinishedContestCount: 0, uncrownedCupCount: 0 });
    await expect(closer(AFTER_SUPER_BOWL).closeYear(year.key)).resolves.toBe(false);
  });

  it('ignores a draft that can never open, its event over, and never reopens a closed year or writes its standings twice', async () => {
    const year = await footballYear();
    await year.contest('Divisional pool', 'COMPLETED', year.divisional.seasonSlotId);
    await year.contest('Forgotten draft', 'DRAFT', year.superBowl.seasonSlotId);
    await getPrisma().sportEvent.update({ where: { id: year.superBowl.event.id }, data: { status: 'COMPLETED' } });
    const repo = new PrismaLeagueChampionshipYearRepository(getAppPrisma());

    await expect(repo.readYearState(year.key, AFTER_SUPER_BOWL)).resolves.toEqual({ contestCount: 1, unfinishedContestCount: 0, uncrownedCupCount: 0 });
    await expect(closer(AFTER_SUPER_BOWL).closeYear(year.key)).resolves.toBe(true);
    const squad = await getPrisma().squad.create({ data: { leagueId: year.league.id, name: 'Late', createdBy: await commissionerOf(year.league.id) } });
    await expect(repo.close(year.key, new Date('2026-03-01T12:00:00.000Z'), [{ squadId: squad.id, position: 1, displayPosition: '1', points: 10 }], [])).resolves.toBe(false);
    expect(await repo.findClosedYears(year.league.id)).toEqual([{ championshipYear: 2025, closedAt: AFTER_SUPER_BOWL, ...CLOSED_ON_DEFAULTS, standings: [] }]);
    expect(await getPrisma().leagueChampionshipYearStanding.count({ where: { squadId: squad.id } })).toBe(0);
  });

  it('stores the standings of a year closed before the close stored them on the profile its close froze, though the league has changed profile since, and the check then finds it no more', async () => {
    const year = await footballYear();
    const owner = await commissionerOf(year.league.id);
    const [eagles, hawks] = await Promise.all(['Eagles', 'Hawks'].map((name) => getPrisma().squad.create({ data: { leagueId: year.league.id, name, createdBy: owner } })));
    const pool = await year.contest('Divisional pool', 'COMPLETED', year.divisional.seasonSlotId);
    await getPrisma().contest.update({ where: { id: pool.id }, data: { settledAt: new Date('2026-01-18T06:00:00.000Z') } });
    await getPrisma().contestSquadFinish.createMany({
      data: [[eagles, 1], [hawks, 2]].map(([squad, place]) => ({
        leagueId: year.league.id, championshipYear: 2025, squadId: (squad as { id: string }).id, contestId: pool.id, place: place as number, tiedCount: 1, rankedEntryCount: 2,
      })),
    });
    // Closed on Top 10 before #2666 stored places; the league has moved to Standard since.
    await getPrisma().leagueChampionshipYear.create({
      data: { leagueId: year.league.id, championshipYear: 2025, closedAt: AFTER_SUPER_BOWL, ...CLOSED_ON_DEFAULTS, platformPointsProfileId: TOP_TEN_PROFILE.id },
    });
    await getPrisma().league.update({ where: { id: year.league.id }, data: { platformPointsProfileId: STANDARD_PROFILE.id } });
    const years = new PrismaChampionshipYearRepository(getAppPrisma());
    expect(await years.findClosedYearsWithoutStandings()).toContainEqual(year.key);

    await expect(closer(new Date('2026-03-01T00:00:00.000Z')).closeJobYear(year.key)).resolves.toEqual({ changedCount: 1 });

    expect(await getPrisma().leagueChampionshipYearStanding.findMany({
      where: { leagueChampionshipYear: { leagueId: year.league.id } },
      select: { squadId: true, position: true, points: true },
      orderBy: { position: 'asc' },
    })).toEqual([
      // Top 10's 25 and 18, in tenths of a point; Standard's would be 1000 and 800.
      { squadId: eagles.id, position: 1, points: 250 },
      { squadId: hawks.id, position: 2, points: 180 },
    ]);
    // The close and its frozen profile are kept.
    expect(await getPrisma().leagueChampionshipYear.findUniqueOrThrow({ where: { leagueId_championshipYear: year.key }, select: { closedAt: true, platformPointsProfileId: true } }))
      .toEqual({ closedAt: AFTER_SUPER_BOWL, platformPointsProfileId: TOP_TEN_PROFILE.id });
    // Storing a closed year's places is no close: no year in review goes out again (#2666).
    expect(await yearReviewJobs(year.league.id)).toEqual([]);
    expect(await years.findClosedYearsWithoutStandings()).not.toContainEqual(year.key);
    await expect(closer(new Date('2026-03-01T00:00:00.000Z')).closeJobYear(year.key)).resolves.toEqual({ changedCount: 0 });
  });

  it('holds a year open while a cup of it has not crowned, every contest final, and closes it once the cup crowns (#2036)', async () => {
    const year = await footballYear();
    await year.contest('Divisional pool', 'COMPLETED', year.divisional.seasonSlotId);
    const cup = await getPrisma().cup.create({
      data: { leagueId: year.league.id, sportLeagueId: year.sportLeague.id, sportLeagueSeasonId: year.sportLeagueSeasonId, cupDefinitionId: await ensureSeasonCupDefinition(year.sportLeague.id, getPrisma()) },
    });
    const repo = new PrismaLeagueChampionshipYearRepository(getAppPrisma());

    await expect(repo.readYearState(year.key, AFTER_SUPER_BOWL)).resolves.toMatchObject({ unfinishedContestCount: 0, uncrownedCupCount: 1 });
    await expect(closer(AFTER_SUPER_BOWL).closeYear(year.key)).resolves.toBe(false);
    await getPrisma().cup.update({ where: { id: cup.id }, data: { status: 'CROWNED', crownedAt: AFTER_SUPER_BOWL, crownedPointsProfileId: STANDARD_PROFILE.id } });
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
    // poolmaster-allow-computed-write: resets global year rows an earlier run settled; teardown of shared rows, not test data
    await getPrisma().championshipYear.updateMany({ where: { id: { in: [YEAR - 1, YEAR, YEAR + 1, YEAR + 2, YEAR + 3, YEAR + 4] } }, data: { status: 'OPEN', settledAt: null } });
  });

  // The CHECK_CHAMPIONSHIP_YEAR job's check of one year, as if run at `now`.
  // One year's check, as if run at `now`, ended as the runner ends it: the year ends it answers are queued.
  const check = (now: Date) => {
    const { queue } = integrationBackgroundJobs(getAppPrisma());
    const service = new ChampionshipYearCheck({
      years: new PrismaChampionshipYearRepository(getAppPrisma()),
      jobs: queue,
      findings: integrationSyncFindings(getAppPrisma()),
      now: () => now,
    });
    return {
      checkJobYear: async (payload: { championshipYear: number }) => endOfAnswer(await service.checkJobYear(payload), (requests) => queue.enqueueAll(requests)),
      checkYear: async (year: number) => {
        const checked = await service.checkYear(year);
        if ('jobs' in checked) await queue.enqueueAll(checked.jobs);
        return checked;
      },
    };
  };
  // The hourly check, as if run at `now`: it only queues each due year's check job.
  const sweep = (now: Date) => runnableSweep((sweeps) => new ChampionshipYearSettleScheduler({ sweeps,
    unitOfWork: passThroughUnitOfWork,
    years: new PrismaChampionshipYearRepository(getAppPrisma()),
    jobs: integrationBackgroundJobs(getAppPrisma()).queue,
    jobLock: { runExclusive: async (_key, work) => { await work(); return true; } },
    now: () => now,
  }));

  async function datedYear(championshipYear = YEAR) {
    return footballYear(championshipYear, { divisional: DIVISIONAL_ENDS, superBowl: SUPER_BOWL_ENDS });
  }

  it('reads each Season of the year with its real slots grouped, and keeps the year undated while a real slot has no end', async () => {
    // A year of this test's own: its undated slot would hold the next test's year open.
    const year = await datedYear(YEAR - 1);
    const repo = new PrismaChampionshipYearRepository(getAppPrisma());

    const yearSeasons = async (sportLeagueId: string) => (await repo.readSettleSeasons([YEAR - 1])).get(YEAR - 1)?.filter((season) => season.sportLeagueId === sportLeagueId);
    const seasons = await yearSeasons(year.sportLeague.id);
    // Nothing asked, nothing read.
    expect(await repo.readSettleSeasons([])).toEqual(new Map());
    // The fixture's sport league has no provider, so no correction window is added.
    expect(seasons).toEqual([{ sportLeagueId: year.sportLeague.id, slotCount: 2, datedSlotCount: 2, latestEndsAt: SUPER_BOWL_ENDS, statCorrectionHours: 0 }]);

    // A fed sport league adds its provider league's correction window; a Season whose slots are all
    // cancelled has none to play and counts none.
    const fed = await footballYear(YEAR - 1);
    const providerLeague = await getPrisma().providerLeague.findFirstOrThrow({ select: { id: true, statCorrectionHours: true } });
    const mapping = await getPrisma().sportLeagueProviderMapping.create({ data: { sportLeagueId: fed.sportLeague.id, providerLeagueId: providerLeague.id } });
    await getPrisma().sportLeague.update({ where: { id: fed.sportLeague.id }, data: { selectedProviderMappingId: mapping.id } });
    await setSlotStatusByHand(getPrisma(), [fed.divisional.seasonSlotId, fed.superBowl.seasonSlotId], SeasonSlotStatus.CANCELLED, fed.rootAdmin.user.id);
    expect(await yearSeasons(fed.sportLeague.id))
      .toEqual([{ sportLeagueId: fed.sportLeague.id, slotCount: 0, datedSlotCount: 0, latestEndsAt: null, statCorrectionHours: providerLeague.statCorrectionHours }]);

    await testSlotIdIn(getPrisma(), year.sportLeague.id, year.sportLeagueSeasonId, new Date('2088-02-15T20:00:00.000Z'), null, false);
    await expect(check(AFTER_SETTLE).checkYear(YEAR - 1)).resolves.toMatchObject({ outcome: 'NOT_DUE' });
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

    await getPrisma().contest.update({ where: { id: live.id }, data: { status: 'COMPLETED' } });
    await expect(check(AFTER_SETTLE).checkYear(YEAR)).resolves.toMatchObject({ outcome: 'CLOSING_LEAGUES' });
    expect(await waitingFindings()).toEqual([{ status: 'RESOLVED' }]);
    expect(await getPrisma().backgroundJob.findMany({
      where: { dedupeKey: `CLOSE_LEAGUE_CHAMPIONSHIP_YEAR:${year.league.id}:${String(YEAR)}` },
      select: { type: true, payload: true },
    })).toEqual([{ type: 'CLOSE_LEAGUE_CHAMPIONSHIP_YEAR', payload: { leagueId: year.league.id, championshipYear: YEAR } }]);

    await expect(closer(AFTER_SETTLE).closeJobYear(year.key)).resolves.toEqual({ changedCount: 1 });
    await expect(expectSecondRunWritesNothing(() => closer(AFTER_SETTLE).closeJobYear(year.key))).resolves.toEqual({ changedCount: 0 });
    await expect(new PrismaChampionshipYearRepository(getAppPrisma()).findLeaguesToClose(YEAR)).resolves.toEqual([]);
    await expect(check(AFTER_SETTLE).checkYear(YEAR)).resolves.toMatchObject({ outcome: 'SETTLED' });
    expect(await getPrisma().championshipYear.findUniqueOrThrow({ where: { id: YEAR }, select: { status: true, settledAt: true } })).toEqual({ status: 'SETTLED', settledAt: AFTER_SETTLE });
  });

  it('[late-data] holds a fed league\'s year through its provider league\'s stat correction window after the last slot ends, then queues and closes the league\'s year once, and a second close writes nothing', async () => {
    // A year of this test's own, so the year settled above does not answer for it.
    const year = await datedYear(YEAR + 1);
    const providerLeague = await getPrisma().providerLeague.findFirstOrThrow({ where: { statCorrectionHours: { gt: 0 } }, select: { id: true, statCorrectionHours: true }, orderBy: { id: 'asc' } });
    const mapping = await getPrisma().sportLeagueProviderMapping.create({ data: { sportLeagueId: year.sportLeague.id, providerLeagueId: providerLeague.id } });
    await getPrisma().sportLeague.update({ where: { id: year.sportLeague.id }, data: { selectedProviderMappingId: mapping.id } });
    await year.contest('Super Bowl pool', 'COMPLETED', year.superBowl.seasonSlotId);
    await getPrisma().sportEvent.update({ where: { id: year.superBowl.event.id }, data: { status: 'COMPLETED' } });
    const windowCloses = SUPER_BOWL_ENDS.getTime() + providerLeague.statCorrectionHours * 60 * 60_000;
    const insideWindow = new Date(windowCloses - 60 * 60_000);
    const afterWindow = new Date(windowCloses + 60 * 60_000);
    const closeJobs = () => getPrisma().backgroundJob.count({ where: { dedupeKey: `CLOSE_LEAGUE_CHAMPIONSHIP_YEAR:${year.league.id}:${String(YEAR + 1)}` } });

    // Every contest is final and the last slot has ended, but a stat correction may still land.
    await expect(check(insideWindow).checkYear(YEAR + 1)).resolves.toMatchObject({ outcome: 'NOT_DUE' });
    await expect(closeJobs()).resolves.toBe(0);

    await expect(check(afterWindow).checkYear(YEAR + 1)).resolves.toMatchObject({ outcome: 'CLOSING_LEAGUES' });
    await expect(check(afterWindow).checkYear(YEAR + 1)).resolves.toMatchObject({ outcome: 'CLOSING_LEAGUES' });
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
    const due = await expectSecondRunWritesNothing(() => sweep(AFTER_SETTLE).checkYears(), { addsOnly: { background_jobs: 'the check queues one check job per due year' } });
    expect(due).toContain(YEAR + 3);
    await expect(checkJobs()).resolves.toEqual([{ type: 'CHECK_CHAMPIONSHIP_YEAR', payload: { championshipYear: YEAR + 3 }, status: 'QUEUED' }]);
    // An hour later, the year's job still waiting, the check queues no second one.
    await sweep(AFTER_SETTLE).checkYears();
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
      await expect(expectSecondRunWritesNothing(() => check(AFTER_SETTLE).checkJobYear({ championshipYear: YEAR + 2 }), { ignoreColumns: FINDING_SEEN_AGAIN }))
        .resolves.toBe(DISCARD_BACKGROUND_JOB);

      await getPrisma().contest.update({ where: { id: live.id }, data: { status: 'COMPLETED' } });
      await expect(check(AFTER_SETTLE).checkJobYear({ championshipYear: YEAR + 2 })).resolves.toEqual({ changedCount: 1, result: { championshipYear: YEAR + 2, outcome: 'CLOSING_LEAGUES' } });
      // The year end still waits: none is queued twice, and the run leaves no row.
      await expect(expectSecondRunWritesNothing(() => check(AFTER_SETTLE).checkJobYear({ championshipYear: YEAR + 2 }))).resolves.toBe(DISCARD_BACKGROUND_JOB);

      await closer(AFTER_SETTLE).closeJobYear(year.key);
      await expect(check(AFTER_SETTLE).checkJobYear({ championshipYear: YEAR + 2 })).resolves.toEqual({ changedCount: 1, result: { championshipYear: YEAR + 2, outcome: 'SETTLED' } });
      await expect(expectSecondRunWritesNothing(() => check(AFTER_SETTLE).checkJobYear({ championshipYear: YEAR + 2 }))).resolves.toBe(DISCARD_BACKGROUND_JOB);
    });
  });

  it('[leaves-others] PrismaChampionshipYearRepository.settle settles a year once and never moves a settled year, which the check then no longer reads, leaving another open year open', async () => {
    const repo = new PrismaChampionshipYearRepository(getAppPrisma());
    await footballYear(YEAR + 1);
    await footballYear(YEAR + 2);

    await expect(repo.findOpenYears()).resolves.toContain(YEAR + 1);
    await expect(repo.settle(YEAR + 1, AFTER_SETTLE)).resolves.toBe(true);
    await expect(repo.settle(YEAR + 1, new Date('2088-03-01T00:00:00.000Z'))).resolves.toBe(false);
    expect(await getPrisma().championshipYear.findUniqueOrThrow({ where: { id: YEAR + 1 }, select: { status: true, settledAt: true } })).toEqual({ status: 'SETTLED', settledAt: AFTER_SETTLE });
    await expect(repo.findOpenYears()).resolves.not.toContain(YEAR + 1);
    expect(await getPrisma().championshipYear.findUniqueOrThrow({ where: { id: YEAR + 2 }, select: { status: true, settledAt: true } })).toEqual({ status: 'OPEN', settledAt: null });
  });
});

describe('the championship calendar\'s reads against Postgres (#2021)', () => {
  const BEFORE_SUPER_BOWL = new Date('2026-01-20T12:00:00.000Z');

  it('reads the league\'s contest years with the live one marked and its unfinished contests named, its closed years, and only the open year\'s slots still to play', async () => {
    const year = await footballYear();
    await year.finish(year.divisional.seasonSlotId);
    const live = await year.contest('Super Bowl pool', 'ACTIVE', year.superBowl.seasonSlotId);
    const done = await year.contest('Divisional pool', 'COMPLETED', year.divisional.seasonSlotId);
    await getPrisma().leagueChampionshipYear.create({ data: { leagueId: year.league.id, championshipYear: 2023, closedAt: new Date('2024-02-12T12:00:00.000Z'), ...CLOSED_ON_DEFAULTS } });

    const input = await new PrismaLeagueChampionshipYearRepository(getAppPrisma()).readCalendarInput(year.league.id, BEFORE_SUPER_BOWL);

    expect(input.contestYears).toEqual([2025]);
    expect(input.unfinishedContests).toEqual([{ id: live.id, name: live.name, championshipYear: 2025, status: 'ACTIVE' }]);
    expect(input.unfinishedContests.map((contest) => contest.id)).not.toContain(done.id);
    expect(input.closedYears).toEqual([2023]);
    expect(input.unfinishedSlots).toEqual([expect.objectContaining({ championshipYear: 2025, sportLeagueId: year.sportLeague.id, startsAt: expect.any(Date) })]);
    expect(input.currentSeasonYears.every((value) => Number.isInteger(value))).toBe(true);
  });

  it('reads the current championship year of every active sport league that has a current Season, and none for an active league with none yet', async () => {
    const year = await footballYear();
    const prisma = getPrisma();
    // An active league with no Season yet, so none is current.
    const sport = await prisma.sport.findUniqueOrThrow({ where: { sport: Sport.FOOTBALL }, select: { id: true, sport: true } });
    await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Year Close League ${randomUUID().slice(0, 8)} unseasoned`, isActive: true } });
    const active = await prisma.sportLeague.findMany({ where: { isActive: true }, select: { currentSeason: { select: { championshipYear: true } } } });

    const input = await new PrismaLeagueChampionshipYearRepository(getAppPrisma()).readCalendarInput(year.league.id, BEFORE_SUPER_BOWL);

    expect(active.some((league) => league.currentSeason === null)).toBe(true);
    const byYear = (left: number, right: number) => left - right;
    expect([...input.currentSeasonYears].sort(byYear)).toEqual(active.flatMap((league) => (league.currentSeason === null ? [] : [league.currentSeason.championshipYear])).sort(byYear));
  });

  it('reads the league\'s finished contests only grouped by year, never row by row, however many years of them it has', async () => {
    const year = await footballYear();
    await year.contest('Divisional pool', 'COMPLETED', year.divisional.seasonSlotId);
    await year.contest('Super Bowl pool', 'ACTIVE', year.superBowl.seasonSlotId);

    const { result, statements } = await recordStatements(() => new PrismaLeagueChampionshipYearRepository(getAppPrisma()).readCalendarInput(year.league.id, BEFORE_SUPER_BOWL));

    expect(result.contestYears).toEqual([2025]);
    const contestReads = statementsOn(statements, StatementVerb.SELECT, 'contests').map((statement) => statement.sql);
    expect(contestReads).toHaveLength(2);
    expect(contestReads.filter((sql) => sql.includes('GROUP BY'))).toHaveLength(1);
    expect(contestReads.filter((sql) => !sql.includes('GROUP BY')).every((sql) => sql.includes('"status" <> '))).toBe(true);
  });

  it('reads no slots for a year the league has closed, and none for a league with no contests', async () => {
    const year = await footballYear();
    await year.contest('Divisional pool', 'COMPLETED', year.divisional.seasonSlotId);
    await getPrisma().leagueChampionshipYear.create({ data: { leagueId: year.league.id, championshipYear: 2025, closedAt: BEFORE_SUPER_BOWL, ...CLOSED_ON_DEFAULTS } });
    const repo = new PrismaLeagueChampionshipYearRepository(getAppPrisma());

    expect((await repo.readCalendarInput(year.league.id, BEFORE_SUPER_BOWL)).unfinishedSlots).toEqual([]);
    const empty = await getPrisma().league.create({ data: { cupName: 'Empty Cup', leagueCode: `EMP${randomUUID().slice(0, 8).toUpperCase()}`, name: 'Empty League' } });
    await expect(repo.readCalendarInput(empty.id, BEFORE_SUPER_BOWL)).resolves.toEqual(expect.objectContaining({ contestYears: [], unfinishedContests: [], closedYears: [], unfinishedSlots: [] }));
  });
});
