/**
 * #1268 — a week of game picks is judged under the entry's lock, against real Postgres. A submit
 * and a change to the same week can both load it before either writes; whichever writes second
 * must judge the week the first one left, not the week it loaded. Each case pins both sides: the
 * second request reaches its write, having loaded the week, before the first may write, and then
 * waits until the first has committed, so the interleaving is the same on every run.
 */
import { PrismaBracketSeatRepository } from '../../../packages/core-api/src/adapters/prisma-bracket-seat-repository';
import { expect } from '@jest/globals';
import {
  ContestEntryStatus,
  ContestStatus,
  PickEmMode,
  ContestType,
  SportEventStatus,
  contestEntrySlotStatus,
  storedContestRules,
} from '@poolmaster/shared/domain';
import type { ContestEntryRoundMatchPredictionRepository } from '@poolmaster/shared/db';
import {
  PrismaContestConfigurationRepository,
  PrismaContestEntryRoundMatchPredictionRepository,
  PrismaContestEntryRepository,
  PrismaContestRepository,
  PrismaSportLeagueParticipantRepository,
  PrismaSportEventRoundMatchRepository,
  PrismaSportEventParticipantRepository,
  PrismaSportEventRepository,
  PrismaSquadMembershipRepository,
} from '../../../packages/core-api/src/adapters';
import { createEventGamesReader, createGameResultsReader } from '../../../packages/core-api/src/modules/events/wiring';
import { PredictionService } from '../../../packages/core-api/src/modules/selections/prediction-service';
import { expectDefined } from '../../support/expect-defined';
import { cleanupTestData, getAppPrisma, getPrisma, integrationAdapters, integrationEventResults, integrationOwners, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { DAY, seedFootballWeek, seedLeagueWithTeams } from '../list-route-seeds';
import { testDomainEvents } from '../../support/domain-events';
import { HOME_SIDE } from '../../support/match-sides';
import { rowSideId, rowSideTeam } from '../../support/match-rows';
import { contestOnEvents, contestTemplateId, entrySlotOfEventInFixture } from '../../support/contest-rows';
import { templateScoringConfigurationId } from '../../support/scoring-configuration';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { rowLocksOver } from '../../support/lock-code';
import { calledVia, viaMemberRequest } from '../../support/in-memory-background-jobs';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** Resolves once `open` is called. */
function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

/** A prediction service on the real adapters whose predictions wait for `before` ahead of each write. */
function predictionService(before: () => Promise<void> = async () => {}) {
  const prisma = getPrisma();
  const real = new PrismaContestEntryRoundMatchPredictionRepository(getAppPrisma());
  const predictions: ContestEntryRoundMatchPredictionRepository = {
    findByEntryAndEvent: (...args) => real.findByEntryAndEvent(...args),
    findByEntriesAndEvent: (...args) => real.findByEntriesAndEvent(...args),
    findByEntriesAndEvents: (...args) => real.findByEntriesAndEvents(...args),
    findInSeasonSlots: (...args) => real.findInSeasonSlots(...args),
    findMissedInSettledSlots: (...args) => real.findMissedInSettledSlots(...args),
    hasAnyOnMatch: (...args) => real.hasAnyOnMatch(...args),
    findContestsToVoid: (...args) => real.findContestsToVoid(...args),
    voidOnMatches: (...args) => real.voidOnMatches(...args),
    findVoidedOnMatches: (...args) => real.findVoidedOnMatches(...args),
    saveSettled: (...args) => real.saveSettled(...args),
    save: async (change) => {
      await before();
      return real.save(change);
    },
  };
  // A member's pick requests (#3414).
  return calledVia(new PredictionService({ eventResults: integrationEventResults(getAppPrisma()), scopeLocks: integrationAdapters(getAppPrisma()).scopeLocks,
    now: () => new Date(),
    seats: new PrismaBracketSeatRepository(getAppPrisma()),
    polls: integrationOwners(getAppPrisma()).events.weekPolls,
    domainEvents: testDomainEvents(),
    contests: new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma())),
    configurations: new PrismaContestConfigurationRepository(getAppPrisma()),
    entries: new PrismaContestEntryRepository(getAppPrisma(), rowLocksOver(getAppPrisma())),
    squadMemberships: new PrismaSquadMembershipRepository(prisma, rowLocksOver(getAppPrisma())),
    sportEvents: new PrismaSportEventRepository(getAppPrisma()),
    matches: new PrismaSportEventRoundMatchRepository(getAppPrisma()),
    field: new PrismaSportEventParticipantRepository(getAppPrisma()),
    participants: new PrismaSportLeagueParticipantRepository(getAppPrisma(), rowLocksOver(getAppPrisma())),
    predictions,
    eventGames: createEventGamesReader(integrationAdapters(getAppPrisma())),
    gameResults: createGameResultsReader(integrationAdapters(getAppPrisma())),
    slotStandings: integrationAdapters(getAppPrisma()).contestEntrySlotStandings,
  }), viaMemberRequest);
}

/**
 * Two services for one race. `second`'s request loads the week, says it has reached its write,
 * and waits there until `first`'s request has committed; `first` writes only once `second` has
 * reached its write. Call `firstDone` when `first`'s request settles.
 */
function race() {
  const reachedWrite = gate();
  const firstCommitted = gate();
  return {
    first: predictionService(() => reachedWrite.opened),
    second: predictionService(async () => {
      reachedWrite.open();
      await firstCommitted.opened;
    }),
    firstDone: firstCommitted.open,
  };
}

/** An OPEN straight-up pick'em pool over a three-game week next month, one entry with every game picked and its tiebreaker given, still a draft. */
async function seedPickedWeek() {
  const prisma = getPrisma();
  const seeded = await seedLeagueWithTeams(1);
  const squad = expectDefined(seeded.squads[0]);
  const { event, games } = await seedFootballWeek({ games: 3, startDate: new Date(Date.now() + 30 * DAY), status: SportEventStatus.SCHEDULED });
  const contest = await prisma.contest.create({
    data: {
      leagueId: seeded.league.id,
      ...(await contestOnEvents(prisma, [event.id])),
      name: `Week lock ${seeded.suffix}`,
      status: ContestStatus.OPEN,
      contestType: ContestType.PICK_EM,
    },
  });
  await prisma.contestConfiguration.create({
    data: {
      scoringConfigurationId: await templateScoringConfigurationId(prisma, await contestTemplateId(prisma, contest.id)),
      contestId: contest.id,
      templateId: await contestTemplateId(prisma, contest.id),
      rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null }),
    },
  });
  // The week's entry slot (#2016): its status and tiebreaker sit on the entry's row for it.
  const contestSeasonSlotId = expectDefined(entrySlotOfEventInFixture(expectDefined(await new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findWithDrawById(contest.id)), event.id));
  const entry = await prisma.contestEntry.create({
    data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: squad.name, slots: { create: [{ contestSeasonSlotId, tiebreakerValue: 41 }] } },
  });
  await prisma.contestEntryRoundMatchPrediction.createMany({
    data: games.map((game) => ({
      contestEntryId: entry.id,
      sportEventRoundMatchId: game.id,
      sportEventParticipantId: expectDefined(rowSideTeam(game, HOME_SIDE) ?? undefined),
      sportEventRoundMatchSideId: rowSideId(game, HOME_SIDE),
      pickedAt: new Date(),
    })),
  });
  const owner = await prisma.squadMembership.findFirstOrThrow({ where: { squadId: squad.id } });
  const week = { contestId: contest.id, entryId: entry.id, contestSeasonSlotId, actorUserId: owner.userId };
  /** The week as it was left: its status, and how many of its games have a pick. */
  const stored = async () => {
    const after = expectDefined(await new PrismaContestEntryRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findByIdWithSquad(entry.id));
    return {
      status: contestEntrySlotStatus(after, contestSeasonSlotId),
      pickedCount: await prisma.contestEntryRoundMatchPrediction.count({ where: { contestEntryId: entry.id } }),
    };
  };
  return { week, games, stored };
}

describe('a week of game picks judged under the entry\'s lock (#1268)', () => {
  it('refuses a submit whose week lost its tiebreaker to a save that committed while the submit waited to write', async () => {
    const { week, stored } = await seedPickedWeek();
    const { first, second, firstDone } = race();

    const [submit, save] = await Promise.allSettled([
      second.submitGamePicks(week),
      first.saveGamePicks({ ...week, picks: [], tiebreakerValue: null }).finally(firstDone),
    ]);

    expect(save.status).toBe('fulfilled');
    expect(submit).toMatchObject({ status: 'rejected', reason: { code: 'PREDICTION_TIEBREAKER_MISSING' } });
    await expect(stored()).resolves.toEqual({ status: ContestEntryStatus.DRAFT, pickedCount: 3 });
  });

  it('submits a complete week, and a second submit of it changes nothing', async () => {
    const { week, stored } = await seedPickedWeek();

    const view = await predictionService().submitGamePicks(week);
    const again = await predictionService().submitGamePicks(week);

    expect(view).toMatchObject({ status: ContestEntryStatus.SUBMITTED, pickedCount: 3, canSubmit: false });
    expect(again.submittedAt).toEqual(view.submittedAt);
    await expect(stored()).resolves.toEqual({ status: ContestEntryStatus.SUBMITTED, pickedCount: 3 });
  });
});

/**
 * An OPEN survivor pool over two weeks next month, one entry with the same team picked in both,
 * both still drafts (#1326): week 2's home team is the one week 1's home team stands for.
 */
async function seedSameTeamTwice() {
  const prisma = getPrisma();
  const seeded = await seedLeagueWithTeams(1);
  const squad = expectDefined(seeded.squads[0]);
  const weekOne = await seedFootballWeek({ games: 1, startDate: new Date(Date.now() + 30 * DAY), status: SportEventStatus.SCHEDULED });
  // In week one's Season, whichever year each week starts in: a contest's weeks are one Season's.
  const weeks = [
    weekOne,
    await seedFootballWeek({ games: 1, startDate: new Date(Date.now() + 37 * DAY), status: SportEventStatus.SCHEDULED, sportLeagueSeasonId: weekOne.event.sportLeagueSeasonId }),
  ] as const;
  const [firstGame, secondGame] = weeks.map((week) => expectDefined(week.games[0]));
  const homeRow = (game: typeof firstGame) => expectDefined(rowSideTeam(game, HOME_SIDE) ?? undefined);
  const { participantId } = await prisma.sportEventParticipant.findUniqueOrThrow({ where: { id: homeRow(firstGame) } });
  await prisma.sportEventParticipant.update({ where: { id: homeRow(secondGame) }, data: { participantId } });
  const contest = await prisma.contest.create({
    data: {
      leagueId: seeded.league.id,
      ...(await contestOnEvents(prisma, weeks.map((week) => week.event.id))),
      name: `Survivor lock ${seeded.suffix}`,
      status: ContestStatus.OPEN,
      contestType: ContestType.SURVIVOR,
    },
  });
  await prisma.contestConfiguration.create({
    data: {
      scoringConfigurationId: await templateScoringConfigurationId(prisma, await contestTemplateId(prisma, contest.id)),
      contestId: contest.id,
      templateId: await contestTemplateId(prisma, contest.id),
      rulesConfigurationId: await newRulesConfigurationId(prisma, storedContestRules({ contestType: ContestType.SURVIVOR })),
    },
  });
  const stored = expectDefined(await new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findWithDrawById(contest.id));
  const slotIds = weeks.map((week) => expectDefined(entrySlotOfEventInFixture(stored, week.event.id)));
  const entry = await prisma.contestEntry.create({
    data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: squad.name, slots: { create: slotIds.map((contestSeasonSlotId) => ({ contestSeasonSlotId })) } },
  });
  await prisma.contestEntryRoundMatchPrediction.createMany({
    data: [firstGame, secondGame].map((game) => ({
      contestEntryId: entry.id,
      sportEventRoundMatchId: game.id,
      sportEventParticipantId: homeRow(game),
      sportEventRoundMatchSideId: rowSideId(game, HOME_SIDE),
      pickedAt: new Date(),
    })),
  });
  const owner = await prisma.squadMembership.findFirstOrThrow({ where: { squadId: squad.id } });
  const weekOf = (index: number) => ({ contestId: contest.id, entryId: entry.id, contestSeasonSlotId: expectDefined(slotIds[index]), actorUserId: owner.userId });
  /** Each week's status, in week order. */
  const statuses = async () => {
    const after = expectDefined(await new PrismaContestEntryRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findByIdWithSquad(entry.id));
    return slotIds.map((slotId) => contestEntrySlotStatus(after, slotId));
  };
  return { weekOf, statuses };
}

describe('a survivor week judged against the entry\'s other weeks under its lock (#1326)', () => {
  it('refuses the second of two weeks submitted at once with the same team, leaving it a draft, so the team is used once', async () => {
    const { weekOf, statuses } = await seedSameTeamTwice();
    const { first, second, firstDone } = race();

    const [later, earlier] = await Promise.allSettled([
      second.submitGamePicks(weekOf(1)),
      first.submitGamePicks(weekOf(0)).finally(firstDone),
    ]);

    expect(earlier.status).toBe('fulfilled');
    expect(later).toMatchObject({ status: 'rejected', reason: { code: 'PREDICTION_TEAM_ALREADY_USED' } });
    await expect(statuses()).resolves.toEqual([ContestEntryStatus.SUBMITTED, ContestEntryStatus.DRAFT]);
  });
});
