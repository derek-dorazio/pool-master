/**
 * #1268 — a week of game picks is judged under the entry's lock, against real Postgres. A submit
 * and a change to the same week can both load it before either writes; whichever writes second
 * must judge the week the first one left, not the week it loaded. Each case pins both sides: the
 * second request reaches its write, having loaded the week, before the first may write, and then
 * waits until the first has committed, so the interleaving is the same on every run.
 */
import { expect } from '@jest/globals';
import {
  PicksSubmitRefusal,
  ContestEntryStatus,
  ContestStatus,
  PickEmMode,
  ContestType,
  SportEventStatus,
  contestEntrySlotStatus,
  storedContestRules,
} from '@poolmaster/shared/domain';
import { createEventGamesReader, createGameResultsReader } from '../../../packages/core-api/src/modules/events/wiring';
import type { GamePicks } from '../../../packages/core-api/src/modules/contest-entry-picks';
import { PredictionService } from '../../../packages/core-api/src/modules/selections/prediction-service';
import { expectDefined } from '../../support/expect-defined';
import { asWriteRouteCalls, authHeaders, cleanupTestData, getApp, getAppPrisma, getPrisma, integrationAdapters, integrationContestService, integrationEventResults, integrationOwners, setupIntegrationTests, teardownIntegrationTests, withoutJsonBodyHeaders } from '../helpers';
import { DAY, seedFootballWeek, seedLeagueWithTeams } from '../list-route-seeds';
import { sendWithUncachedMembership } from '../request-usage';
import { recordStatements, statementsOn, StatementVerb } from '../statement-log';
import { testDomainEvents } from '../../support/domain-events';
import { HOME_SIDE } from '../../support/match-sides';
import { rowSideId, rowSideTeam } from '../../support/match-rows';
import { contestOnEvents, contestTemplateId, entrySlotOfEventInFixture } from '../../support/contest-rows';
import { templateScoringConfigurationId } from '../../support/scoring-configuration';
import { newRulesConfigurationId } from '../../support/rules-configuration';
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
  const { contestEntryRoundMatchPredictions: predictions, gamePicks } = integrationAdapters();
  const real = asWriteRouteCalls(gamePicks);
  const waiting: Pick<GamePicks, 'findByEntriesAndEvents' | 'save'> = {
    findByEntriesAndEvents: (...args) => real.findByEntriesAndEvents(...args),
    save: async (change) => {
      await before();
      return real.save(change);
    },
  };
  // A member's pick requests (#3414).
  return calledVia(new PredictionService({ entryDetails: integrationContestService(), eventResults: integrationEventResults(getAppPrisma()), eventRows: integrationAdapters(getAppPrisma()).sportEvents,
    contestTypeDefinitions: integrationAdapters().contestTypeDefinitions,
    now: () => new Date(),
    seats: integrationAdapters().eventBracketSeats,
    polls: integrationOwners(getAppPrisma()).events.weekPolls,
    domainEvents: testDomainEvents(),
    contests: integrationAdapters().contests,
    configurations: integrationAdapters().contestConfigurations,
    entries: integrationAdapters().contestEntries,
    squads: integrationAdapters().squads,
    squadMemberships: integrationAdapters().squadMemberships,
    sportEvents: integrationOwners().events.sportEvents,
    field: integrationOwners().events.sportEventParticipants,
    participants: integrationOwners().participants.participants,
    predictions,
    gamePicks: waiting,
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
  const contestSeasonSlotId = expectDefined(entrySlotOfEventInFixture(expectDefined(await integrationAdapters().contests.findWithDrawById(contest.id)), event.id));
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
    const after = expectDefined(await integrationAdapters().entriesWithSquads.findByIdWithSquad(entry.id));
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
    expect(submit).toMatchObject({ status: 'rejected', reason: { code: 'CONTEST_TIEBREAKER_MISSING' } });
    await expect(stored()).resolves.toEqual({ status: ContestEntryStatus.DRAFT, pickedCount: 3 });
  });

  it('submits over HTTP within the request query budget, reading the sports league only with its event, when the caller\'s membership is not cached (#4198)', async () => {
    const { week } = await seedPickedWeek();
    const owner = await getPrisma().user.findUniqueOrThrow({ where: { id: week.actorUserId } });
    const { leagueId } = await getPrisma().contest.findUniqueOrThrow({ where: { id: week.contestId } });

    const { result: { answer: response, usage }, statements } = await recordStatements(() => sendWithUncachedMembership(leagueId, owner.id, () => getApp().inject({
      method: 'POST',
      url: `/api/v1/selections/${week.contestId}/entries/${week.entryId}/slots/${week.contestSeasonSlotId}/game-picks/submit`,
      headers: withoutJsonBodyHeaders(authHeaders(owner.id, owner.email)),
    })));

    expect(response.statusCode).toBe(200);
    expect(usage.queryCount).toBeLessThanOrEqual(usage.limit);
    // The receipt is headed by the league name the event was read with: no read of the name by itself.
    expect(statementsOn(statements, StatementVerb.SELECT, 'sport_leagues')).toEqual([]);
  });

  it('submits a complete week, and a second submit of it changes nothing', async () => {
    const { week, stored } = await seedPickedWeek();

    const view = await predictionService().submitGamePicks(week);
    const again = await predictionService().submitGamePicks(week);

    expect(view).toMatchObject({ status: ContestEntryStatus.SUBMITTED, pickedCount: 3, submitRefusal: PicksSubmitRefusal.ALREADY_SUBMITTED });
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
  const stored = expectDefined(await integrationAdapters().contests.findWithDrawById(contest.id));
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
    const after = expectDefined(await integrationAdapters().entriesWithSquads.findByIdWithSquad(entry.id));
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

  it('answers on the picks read that the second week cannot be submitted for its used team, once the first week is', async () => {
    const { weekOf } = await seedSameTeamTwice();
    const picks = predictionService();
    const read = async () => (await picks.getGamePicks(weekOf(1))).submitRefusal;
    await expect(read()).resolves.toBeNull();

    await picks.submitGamePicks(weekOf(0));

    await expect(read()).resolves.toBe(PicksSubmitRefusal.TEAM_ALREADY_USED);
  });
});
