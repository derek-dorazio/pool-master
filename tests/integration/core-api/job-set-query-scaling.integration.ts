/**
 * #3719 scope 2: jobs whose set grows with the data cost the same statements for 2 of it as for
 * 20 (`rules/testing-rules.md` §9B *Anything that takes a list or returns one*). Each job runs as the
 * runner runs it, over rows a test seeds the way its file's neighbours do.
 */
import { randomUUID } from 'node:crypto';
import { ContestStatus, EmailTemplateKey, SeasonSlotStatus, entrySlotIdsOf } from '@poolmaster/shared/domain';
import { createEmailOutbox } from '../../../packages/core-api/src/modules/email';
import { createContestEmailJobs } from '../../../packages/core-api/src/modules/notifications';
import { createContestNotices } from '../../../packages/core-api/src/modules/notifications/wiring';
import { fakeLogger } from '../../support/fake-logger';
import { viaJobHandler } from '../../support/in-memory-background-jobs';
import { passSlotKickoffs } from '../../support/clock-passes';
import {
  cleanupTestData,
  createTestUser,
  drainBackgroundJobs,
  getApp,
  getAppPrisma,
  getPrisma,
  integrationAdapters,
  integrationBackgroundJobs,
  integrationEmailConfig,
  integrationEmailOutboxDeps,
  integrationTiers,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import { integrationPlanEntitlements } from '../plan-entitlements';
import { expectSameStatementCount } from '../query-scaling';
import { ContestStandingsMomentJobPayloadSchema } from '../../../packages/core-api/src/modules/notifications/live-standings-job-requests';
import { buildSquaresService } from '../../../packages/core-api/src/composition/services';
import { PrismaSquaresRepository } from '../../../packages/core-api/src/adapters';
import { rowLocksOver } from '../../support/lock-code';
import { contestTemplateId, entrySlotsCreate, writeFixtureConfiguration } from '../../support/contest-rows';
import { TEST_SCORING } from '../../support/scoring-fixtures';
import { testRules } from '../../support/rules-configuration';
import { ContestType } from '@poolmaster/shared/domain';
import { seedSquaresContest } from '../squares-fixture';
import { YearReviewService } from '../../../packages/core-api/src/modules/history/year-review-service';
import { HistoryService } from '../../../packages/core-api/src/modules/history/service';
import { CupService } from '../../../packages/core-api/src/modules/cups/service';
import { ChampionshipYearCloseService } from '../../../packages/core-api/src/modules/championship/year-close-service';
import { PrismaLeagueChampionshipYearRepository } from '../../../packages/core-api/src/adapters';
import { integrationChampionship, viaJobUnit } from '../helpers';
import { testDomainEvents } from '../../support/domain-events';
import { calledVia } from '../../support/in-memory-background-jobs';
import { createLiveStandings } from '../../../packages/core-api/src/modules/notifications/wiring';
import { endJobAnswer, integrationContestService, integrationEventFieldCache } from '../helpers';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import { QueuesJobs } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { homePicks, playGames, predictionService, seedSeasonOfTwoWeeks } from '../season-of-two-weeks';

// No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/**
 * The contest emails' jobs as app.ts wires them: the app's own contest notices over the outbox.
 * Its email waits in the outbox, as on an API-only task, so the sender's delivery stays out of the count.
 */
function contestEmailJobs() {
  const logger = fakeLogger();
  const { email } = createEmailOutbox({ ...integrationEmailOutboxDeps(), readConfig: integrationEmailConfig, planEntitlements: integrationPlanEntitlements(), env: process.env, logger, wakesSender: false });
  const notices = createContestNotices(integrationAdapters(), { tiers: integrationTiers(), email, jobs: integrationBackgroundJobs().queue, appBaseUrl: 'https://app.example.test', logger });
  return createContestEmailJobs(integrationAdapters(), { notices, logger, readEmailConfig: () => ({ rescheduleNoticeGapHours: 24 }) });
}

/**
 * A pick'em season of two weeks with `entries` teams' entries, each a member's of its own, every
 * entry's picks submitted, both weeks played and completed by a root admin, and every job that
 * followed run: the contest is settled.
 */
async function seasonSettledWithEntries(entries: number) {
  return seasonWithEntries(entries, 2);
}

/** The same season with only its first `weeksCompleted` weeks completed: with one, the contest is live and its first week settled. */
async function seasonWithEntries(entries: number, weeksCompleted: number) {
  const prisma = getPrisma();
  const season = await seedSeasonOfTwoWeeks();
  const inputs = [[season.week1.input, season.week2.input]];
  const suffix = randomUUID().slice(0, 8);
  for (let index = 1; index < entries; index += 1) {
    const member = await createTestUser({ displayName: `Settled Member ${suffix}${String(index)}` });
    await prisma.leagueMembership.create({ data: { leagueId: season.contest.leagueId, userId: member.user.id, role: 'MEMBER', status: 'ACTIVE' } });
    const squad = await prisma.squad.create({ data: { leagueId: season.contest.leagueId, createdBy: member.user.id, name: `Settled Team ${suffix} ${String(index)}` } });
    await prisma.squadMembership.create({ data: { squadId: squad.id, leagueId: season.contest.leagueId, userId: member.user.id } });
    const entry = await prisma.contestEntry.create({
      data: { contestId: season.contest.id, squadId: squad.id, entryNumber: 1, name: squad.name, slots: { create: entrySlotIdsOf(season.contest).map((contestSeasonSlotId) => ({ contestSeasonSlotId })) } },
    });
    inputs.push([season.week1.input, season.week2.input].map((input) => ({ ...input, entryId: entry.id, actorUserId: member.user.id })));
  }
  const picks = predictionService();
  for (const weeks of inputs) {
    for (const [index, input] of weeks.entries()) {
      const games = index === 0 ? season.week1.games : season.week2.games;
      await picks.saveGamePicks({ ...input, picks: homePicks(games), tiebreakerValue: 37 });
      await picks.submitGamePicks(input);
    }
  }
  for (const slot of season.contest.coveredSlots) await passSlotKickoffs(prisma, season.event.id, slot.seasonSlotId);
  await playGames(season.event.id, [...season.week1.games, ...season.week2.games].map((game) => game.id));
  const admin = await createTestUser({ displayName: `Settled Admin ${suffix}`, isRootAdmin: true });
  for (const slot of season.contest.coveredSlots.slice(0, weeksCompleted)) {
    const res = await getApp().inject({ method: 'POST', url: `/api/v1/events/${season.event.id}/slots/${slot.seasonSlotId}/status`, headers: admin.headers, payload: { toStatus: SeasonSlotStatus.COMPLETED } });
    if (res.statusCode !== 200) throw new Error(`completing a week answered ${String(res.statusCode)} ${res.body}`);
    await drainBackgroundJobs();
  }
  const { status } = await prisma.contest.findUniqueOrThrow({ where: { id: season.contest.id }, select: { status: true } });
  const expected = weeksCompleted === season.contest.coveredSlots.length ? ContestStatus.COMPLETED : ContestStatus.ACTIVE;
  if (status !== expected) throw new Error(`the season's contest is ${status}, not ${expected}`);
  return { contestId: season.contest.id, settledAt: new Date(), year: { leagueId: season.contest.leagueId, championshipYear: season.contest.championshipYear } };
}

describe('the final results email', () => {
  /**
   * Each member's email shows their own entries' places among every entry's: the entries, their
   * owners and the members are read together, and the emails written in one batch.
   */
  it('CONTEST_SETTLED_EMAILS tells a contest of 2 entries and of 20 their results in the same statements', async () => {
    await expectSameStatementCount({
      seed: seasonSettledWithEntries,
      call: async ({ contestId }) => {
        await contestEmailJobs().contestSettled({ contestId });
        return getPrisma().emailMessage.count({ where: { contestId, templateKey: EmailTemplateKey.CONTEST_RESULTS } });
      },
      rowsShown: (told) => told,
    });
  });
});

/** The live standings emails as app.ts wires them, over the outbox and the app's one contest service. */
function liveStandings() {
  const logger = fakeLogger();
  const { email } = createEmailOutbox({ ...integrationEmailOutboxDeps(), readConfig: integrationEmailConfig, planEntitlements: integrationPlanEntitlements(), env: process.env, logger, wakesSender: false });
  return createLiveStandings(integrationAdapters(), {
    email, jobs: integrationBackgroundJobs().queue, readConfig: integrationEmailConfig, appBaseUrl: 'https://app.example.test', logger,
    planEntitlements: integrationPlanEntitlements(), leaderboards: integrationContestService(), fieldCache: integrationEventFieldCache,
  });
}

describe('the live standings email', () => {
  /**
   * A live contest's week settled, its buffer passed: its check finds the week's standings email
   * due, and the moment's job tells every member the board of every entry. The entries, their
   * places last told and the members are read together, and the emails written in one batch.
   */
  it('CONTEST_LIVE_STANDINGS and CONTEST_STANDINGS_MOMENT tell a live contest of 2 entries and of 20 its week\'s standings in the same statements', async () => {
    const dueAt = (settledAt: Date) => new Date(settledAt.getTime() + (integrationEmailConfig().standingsBufferMinutes + 1) * 60_000);
    await expectSameStatementCount({
      seed: (entries) => seasonWithEntries(entries, 1),
      call: async ({ contestId, settledAt }) => {
        const standings = liveStandings();
        const answer = await viaJobHandler(() => standings.tellContest(contestId, dueAt(settledAt)));
        const moments: readonly BackgroundJobRequest[] = answer instanceof QueuesJobs ? answer.jobs : [];
        for (const moment of moments.filter((job) => job.type === BackgroundJobType.CONTEST_STANDINGS_MOMENT)) {
          await endJobAnswer(() => standings.tellMoment(ContestStandingsMomentJobPayloadSchema.parse(moment.payload), dueAt(settledAt)));
        }
        return getPrisma().emailMessage.count({ where: { contestId, templateKey: EmailTemplateKey.CONTEST_STANDINGS } });
      },
      rowsShown: (told) => told,
    });
  });
});

/** A league's year in review as app.ts wires it: its history over the app's championship and cups, and the outbox. */
function yearReviews() {
  const logger = fakeLogger();
  const adapters = integrationAdapters();
  const { email } = createEmailOutbox({ ...integrationEmailOutboxDeps(), readConfig: integrationEmailConfig, planEntitlements: integrationPlanEntitlements(), env: process.env, logger, wakesSender: false });
  const championship = integrationChampionship();
  const cups = new CupService({ now: () => new Date(), cups: adapters.cups, leagues: adapters.leagues, pointsProfiles: adapters.pointsProfiles, liveContests: integrationContestService(), squads: adapters.squads, sportLeagues: adapters.sportLeagues, logger });
  const history = new HistoryService({ finishes: adapters.championships, squads: adapters.squads, leagues: adapters.leagues, championship, cups, closedYears: adapters.leagueChampionshipYears, contests: adapters.contests, now: () => new Date(), logger });
  return new YearReviewService({ history, leagues: adapters.leagues, memberships: adapters.leagueMemberships, squadMemberships: adapters.squadMemberships, users: adapters.users, appBaseUrl: 'https://app.example.test', email, planEntitlements: integrationPlanEntitlements(), logger });
}

/** The CLOSE_LEAGUE_CHAMPIONSHIP_YEAR job's close, as the job runs it. */
const yearCloser = () => calledVia(new ChampionshipYearCloseService({
  years: new PrismaLeagueChampionshipYearRepository(getAppPrisma()),
  leagues: integrationAdapters().leagues,
  pointsProfiles: integrationAdapters().pointsProfiles,
  championshipProfiles: integrationAdapters().championshipProfiles,
  cupContests: integrationAdapters().championships,
  domainEvents: testDomainEvents({ queue: integrationBackgroundJobs().queue }),
  now: () => new Date(),
}), viaJobUnit);

describe('a league\'s championship year', () => {
  it('CLOSE_LEAGUE_CHAMPIONSHIP_YEAR closes a year of 2 teams and of 20 in the same statements, every team\'s final place written with the close', async () => {
    await expectSameStatementCount({
      seed: seasonSettledWithEntries,
      call: async ({ year }) => {
        await yearCloser().closeJobYear(year);
        return getPrisma().leagueChampionshipYearStanding.count({ where: { leagueChampionshipYear: { leagueId: year.leagueId, championshipYear: year.championshipYear } } });
      },
      rowsShown: (placed) => placed,
    });
  });

  /** Each owner's email shows their own team's year: the teams, the year's championship and cups, and the owners are read together, and the emails written in one batch. */
  it('YEAR_IN_REVIEW_EMAILS tells every owner of a year of 2 teams and of 20 in the same statements', async () => {
    await expectSameStatementCount({
      seed: seasonSettledWithEntries,
      call: async ({ year }) => {
        await yearReviews().sendJobYear(year);
        return getPrisma().emailMessage.count({ where: { leagueId: year.leagueId, templateKey: EmailTemplateKey.YEAR_IN_REVIEW } });
      },
      rowsShown: (told) => told,
    });
  });
});

/** A squares board at its Game's lock with `entries` entries, each holding one box of its own. */
async function squaresBoardOfEntries(entries: number) {
  const prisma = getPrisma();
  const fixture = await seedSquaresContest();
  const { leagueId } = await prisma.contest.findUniqueOrThrow({ where: { id: fixture.contestId }, select: { leagueId: true } });
  // A squares board plays its Game's quarters: the slot's definition states them, as a squares-eligible slot's does.
  const { seasonSlot } = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: fixture.sportEventId }, select: { seasonSlot: { select: { sportLeagueCompetitionSlotId: true, sportLeagueId: true } } } });
  await prisma.sportLeagueCompetitionSlot.update({ where: { sportLeagueId_id: { sportLeagueId: seasonSlot.sportLeagueId, id: seasonSlot.sportLeagueCompetitionSlotId } }, data: { periodUnit: 'QUARTER', periodCount: 4 } });
  // The board's rules, as the contest's create writes them: the draw reads its box limit there.
  await writeFixtureConfiguration(prisma, { contestId: fixture.contestId, templateId: await contestTemplateId(prisma, fixture.contestId), rules: testRules(ContestType.SQUARES), scoring: TEST_SCORING });
  const slots = await entrySlotsCreate(prisma, fixture.contestId);
  const entryIds: string[] = [...fixture.entryIds];
  for (let index = entryIds.length; index < entries; index += 1) {
    const squad = await prisma.squad.create({ data: { leagueId, name: `Squares Squad ${String(index + 1)} ${fixture.contestId.slice(0, 8)}`, createdBy: fixture.userId } });
    entryIds.push((await prisma.contestEntry.create({ data: { contestId: fixture.contestId, squadId: squad.id, entryNumber: 1, name: `Squares Entry ${String(index)}`, slots } })).id);
  }
  const squares = new PrismaSquaresRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
  for (const [index, contestEntryId] of entryIds.slice(0, entries).entries()) {
    await squares.claim({ contestId: fixture.contestId, contestEntryId, rowIndex: Math.floor(index / 10), columnIndex: index % 10, claimedByUserId: fixture.userId, maxSquaresPerEntry: 10 });
  }
  return fixture;
}

describe('the squares board\'s automatic draw', () => {
  /** The draw deals the digits once and submits every entry holding a box together, however many entries hold one. */
  it('DRAW_SQUARES_BOARD draws a board of 2 entries\' boxes and of 20 in the same statements', async () => {
    await expectSameStatementCount({
      seed: squaresBoardOfEntries,
      call: async ({ contestId, locksAt }) => {
        const squares = buildSquaresService(integrationAdapters(), { now: () => locksAt, logger: fakeLogger() });
        await squares.drawWhenDue(contestId);
        return getPrisma().contestEntrySlot.count({ where: { contestEntry: { contestId }, status: 'SUBMITTED' } });
      },
      rowsShown: (submitted) => submitted,
    });
  });
});
