/**
 * What settlement saves of each pick and each standing (#3969), on the real settle path: each
 * pick's result and points, the week's tiebreaker actual on its covered slot, and each standing's
 * correct pick count. Only the settle step writes them; a correction leaves them as they were
 * until the slot's Re-settle writes them again together (`domain-model-concepts.md` *settle*).
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { BackgroundJobType, ContestEntryStatus, ContestStatus, ContestType, SeasonSlotStatus, matchPlaceOf, storedContestRules } from '@poolmaster/shared/domain';
import { createContestSettlementService } from '../../../packages/core-api/src/modules/contests/wiring';
import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { automaticResettlesDueNow } from '../../support/automatic-resettle';
import { expectDefined } from '../../support/expect-defined';
import { AWAY_SIDE, HOME_SIDE } from '../../support/match-sides';
import { rowSideId, rowSideTeam } from '../../support/match-rows';
import { testDomainEvents } from '../../support/domain-events';
import { raiseSlotResultsRevision, setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { passSlotKickoffs } from '../../support/clock-passes';
import { contestOnEvents, contestTemplateId } from '../../support/contest-rows';
import { templateScoringConfigurationId } from '../../support/scoring-configuration';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import {
  asJobUnit, cleanupTestData, createTestUser, drainBackgroundJobs, getAppPrisma, getPrisma, integrationAdapters, integrationSettlementWiring,
  setupIntegrationTests, teardownIntegrationTests,
} from '../helpers';
import { expectJobQueuedAgainWritesNothing } from '../run-twice';
import { recordStatements, statementCounts } from '../statement-log';
import { correctResult, playGames, seasonSettled, seedSeasonOfTwoWeeks } from '../season-of-two-weeks';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** A fixed order for the rows read below, which the database answers in any order. */
const byText = (left: unknown, right: unknown) => JSON.stringify(left).localeCompare(JSON.stringify(right));

/** Every saved fact of the contest, by week: each pick's result and points, each week's tiebreaker actual and correct pick count, and the season's. */
async function savedFacts(contest: { id: string; coveredSlots: readonly { contestSeasonSlotId: string }[] }) {
  const prisma = getPrisma();
  const contestId = contest.id;
  const [picks, slots, weekStandings, seasonStandings] = await Promise.all([
    prisma.contestEntryRoundMatchPrediction.findMany({
      where: { contestEntry: { contestId } },
      select: { settledResult: true, settledPoints: true, sportEventRoundMatch: { select: { matchNumber: true, sportEventRound: { select: { roundNumber: true } } } } },
    }),
    prisma.contestSeasonSlot.findMany({ where: { contestId }, select: { id: true, tiebreakerActual: true } }),
    prisma.contestEntrySlotStanding.findMany({ where: { contestId }, select: { contestSeasonSlotId: true, correctPickCount: true, totalScore: true } }),
    prisma.contestEntryStanding.findMany({ where: { contestId }, select: { correctPickCount: true, totalScore: true } }),
  ]);
  // Weeks in the contest's play order of its covered slots.
  const week = (contestSeasonSlotId: string) => contest.coveredSlots.findIndex((slot) => slot.contestSeasonSlotId === contestSeasonSlotId) + 1;
  return {
    picks: picks.map((pick) => [pick.sportEventRoundMatch.sportEventRound.roundNumber, pick.sportEventRoundMatch.matchNumber, pick.settledResult, pick.settledPoints]).sort(byText),
    tiebreakers: contest.coveredSlots.map((covered) => slots.find((slot) => slot.id === covered.contestSeasonSlotId)?.tiebreakerActual),
    weeks: weekStandings.map((standing) => [week(standing.contestSeasonSlotId), standing.correctPickCount, standing.totalScore]).sort(byText),
    season: seasonStandings.map((standing) => [standing.correctPickCount, standing.totalScore]),
  };
}

describe('a pick\'em season settled through its jobs saves what it decided (#3969)', () => {
  it('saves each pick CORRECT for a point, each week\'s tiebreaker total of 37 and two correct picks a week; a correction alone changes none of it, and the slot\'s Re-settle saves the corrected pick BUSTED for no points', async () => {
    const season = await seasonSettled();
    const settled = {
      picks: [[1, 1, 'CORRECT', 1], [1, 2, 'CORRECT', 1], [2, 1, 'CORRECT', 1], [2, 2, 'CORRECT', 1]],
      tiebreakers: [37, 37],
      weeks: [[1, 2, 2], [2, 2, 2]],
      season: [[4, 4]],
    };
    expect(await savedFacts(season.contest)).toEqual(settled);

    // Week 1's first game corrected so the away team won: the saved facts wait for the Re-settle.
    const game = expectDefined((await integrationAdapters(getAppPrisma()).sportEventRoundMatches.findResultsBySportEvent(season.event.id)).find((match) => match.id === season.week1.games[0]?.id));
    await correctResult(season.event.id, matchPlaceOf(game), { winnerSideNumber: AWAY_SIDE, sides: [{ sideNumber: AWAY_SIDE, score: 24 }, { sideNumber: HOME_SIDE, score: 20 }] });
    await drainBackgroundJobs();
    expect(await savedFacts(season.contest)).toEqual(settled);

    await createTestUser({ displayName: 'Settled Facts Re-settle Admin', isRootAdmin: true });
    await automaticResettlesDueNow(getPrisma(), { sportEventId: season.event.id });
    await drainBackgroundJobs();

    // Week 1's tiebreaker game is its last kickoff, the second game, so its total stays 37.
    expect(await savedFacts(season.contest)).toEqual({
      picks: [[1, 1, 'BUSTED', 0], [1, 2, 'CORRECT', 1], [2, 1, 'CORRECT', 1], [2, 2, 'CORRECT', 1]],
      tiebreakers: [37, 37],
      weeks: [[1, 1, 1], [2, 2, 2]],
      season: [[3, 3]],
    });
  });

  it('[run-twice] the settle job queued again for the settled season writes nothing: every pick\'s saved result, each week\'s tiebreaker and each count read as the first run left them', async () => {
    const season = await seasonSettled();
    const saved = await savedFacts(season.contest);
    expect(saved.picks.every(([, , result]) => result === 'CORRECT')).toBe(true);

    await expectJobQueuedAgainWritesNothing(BackgroundJobType.SETTLE_SLOT_CONTESTS, {});
    expect(await savedFacts(season.contest)).toEqual(saved);
  });

  it('a second Re-settle of the same week on the same results saves the same facts again, adding no row', async () => {
    const season = await seasonSettled();
    const settlement = calledVia(createContestSettlementService(integrationAdapters(), undefined, { domainEvents: testDomainEvents(), ...integrationSettlementWiring() }), viaJobHandler);
    const week1 = expectDefined(season.contest.coveredSlots[0]);
    const saved = await savedFacts(season.contest);

    for (let run = 0; run < 2; run += 1) {
      await raiseSlotResultsRevision(getPrisma(), [week1.seasonSlotId]);
      await asJobUnit(() => settlement.settleContest(season.contest.id, { settleAt: new Date() }));
      expect(await savedFacts(season.contest)).toEqual(saved);
    }
  });
});

describe('settling a pick\'em week — query scaling (#3969)', () => {
  /** The season with `entries` submitted entries, half picking home and half away on every week-1 game, the games played and week 1 completed. */
  async function weekOfEntries(entries: number) {
    const prisma = getPrisma();
    const season = await seedSeasonOfTwoWeeks();
    const owner = await createTestUser({ displayName: `Scaling Picks ${randomUUID().slice(0, 8)}` });
    const week1 = expectDefined(season.contest.coveredSlots[0]);
    const games = await integrationAdapters(getAppPrisma()).sportEventRoundMatches.findResultsBySportEvent(season.event.id);
    const weekGames = games.filter((game) => season.week1.games.some((created) => created.id === game.id));
    for (let number = 1; number <= entries; number += 1) {
      const squad = await prisma.squad.create({ data: { leagueId: season.contest.leagueId, createdBy: owner.user.id, name: `Scaling ${String(number)} ${randomUUID().slice(0, 8)}` } });
      const entry = await prisma.contestEntry.create({
        data: {
          contestId: season.contest.id, squadId: squad.id, entryNumber: 1, name: squad.name,
          slots: { create: season.contest.coveredSlots.map((slot) => ({ contestSeasonSlotId: slot.contestSeasonSlotId, ...(slot === week1 && { status: ContestEntryStatus.SUBMITTED, submittedAt: new Date(), tiebreakerValue: 30 + number }) })) },
        },
      });
      const side = number % 2 === 0 ? HOME_SIDE : AWAY_SIDE;
      await prisma.contestEntryRoundMatchPrediction.createMany({
        data: weekGames.map((game) => ({
          contestEntryId: entry.id, sportEventRoundMatchId: game.id, sportEventRoundMatchSideId: rowSideId(game, side),
          sportEventParticipantId: rowSideTeam(game, side), pickedAt: new Date(),
        })),
      });
    }
    await playGames(season.event.id, season.week1.games.map((game) => game.id));
    await setSlotStatusByHand(prisma, [week1.seasonSlotId], SeasonSlotStatus.COMPLETED, (await createTestUser({ isRootAdmin: true })).user.id);
    return season;
  }

  it('reads and writes the same statements to settle a week of 20 entries as one of 2, saving each pick\'s result in one statement per result and points', async () => {
    const settlement = calledVia(createContestSettlementService(integrationAdapters(), undefined, { domainEvents: testDomainEvents(), ...integrationSettlementWiring() }), viaJobHandler);
    const settle = async (season: Awaited<ReturnType<typeof weekOfEntries>>) => {
      const { statements } = await recordStatements(() => asJobUnit(() => settlement.settleContest(season.contest.id, { settleAt: new Date() })));
      const saved = await getPrisma().contestEntryRoundMatchPrediction.groupBy({ by: ['settledResult'], where: { contestEntry: { contestId: season.contest.id } }, _count: true });
      return { counts: statementCounts(statements), saved: Object.fromEntries(saved.map((group) => [String(group.settledResult), group._count])) };
    };
    const [two, twenty] = [await weekOfEntries(2), await weekOfEntries(20)];

    const [settledTwo, settledTwenty] = [await settle(two), await settle(twenty)];
    expect(settledTwenty.counts).toEqual(settledTwo.counts);
    // Home won every game: the home pickers' picks CORRECT, the away pickers' BUSTED, the seeded entry's none.
    expect(settledTwo.saved).toEqual({ CORRECT: 2, BUSTED: 2 });
    expect(settledTwenty.saved).toEqual({ CORRECT: 20, BUSTED: 20 });
  });
});

describe('a survivor week that finishes before the week ahead of it (#3969)', () => {
  /**
   * A survivor contest over the two weeks, entered by Alice and Bob, each submitting one home or
   * away pick a week on the first game: Alice home both weeks unless `aliceWeek1` says otherwise,
   * Bob away in week 1 (a loss, one life) and home in week 2. Both weeks have kicked off; no game
   * is played yet. Home wins every game.
   */
  async function survivorOverTwoWeeks(aliceWeek1: number = HOME_SIDE) {
    const prisma = getPrisma();
    const season = await seedSeasonOfTwoWeeks();
    const owner = await createTestUser({ displayName: `Survivor Order ${randomUUID().slice(0, 8)}` });
    const contest = await prisma.contest.create({
      data: { leagueId: season.contest.leagueId, ...(await contestOnEvents(prisma, [season.event.id])), name: `Survivor order ${randomUUID().slice(0, 8)}`, status: ContestStatus.OPEN, contestType: ContestType.SURVIVOR },
    });
    const templateId = await contestTemplateId(prisma, contest.id);
    await prisma.contestConfiguration.create({
      data: {
        contestId: contest.id, templateId, scoringConfigurationId: await templateScoringConfigurationId(prisma, templateId),
        rulesConfigurationId: await newRulesConfigurationId(prisma, storedContestRules({ contestType: ContestType.SURVIVOR })),
      },
    });
    const stored = expectDefined(await integrationAdapters(getAppPrisma()).contests.findWithDrawById(contest.id));
    const [week1, week2] = stored.coveredSlots;
    const firstGame = (week: typeof season.week1) => expectDefined(week.games[0]);
    const enter = async (name: string, sides: readonly [number, number]) => {
      const squad = await prisma.squad.create({ data: { leagueId: contest.leagueId, createdBy: owner.user.id, name: `${name} ${randomUUID().slice(0, 8)}` } });
      const entry = await prisma.contestEntry.create({
        data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: squad.name, slots: { create: stored.coveredSlots.map((slot) => ({ contestSeasonSlotId: slot.contestSeasonSlotId, status: ContestEntryStatus.SUBMITTED, submittedAt: new Date() })) } },
      });
      await prisma.contestEntryRoundMatchPrediction.createMany({
        data: [season.week1, season.week2].map((week, index) => {
          const game = firstGame(week);
          const side = sides[index] ?? HOME_SIDE;
          return { contestEntryId: entry.id, sportEventRoundMatchId: game.id, sportEventRoundMatchSideId: rowSideId(game, side), sportEventParticipantId: rowSideTeam(game, side), pickedAt: new Date() };
        }),
      });
      return entry.id;
    };
    const alice = await enter('Alice', [aliceWeek1, HOME_SIDE]);
    const bob = await enter('Bob', [AWAY_SIDE, HOME_SIDE]);
    for (const slot of stored.coveredSlots) await passSlotKickoffs(prisma, season.event.id, slot.seasonSlotId);
    const admin = (await createTestUser({ isRootAdmin: true })).user.id;
    const settlement = calledVia(createContestSettlementService(integrationAdapters(), undefined, { domainEvents: testDomainEvents(), ...integrationSettlementWiring() }), viaJobHandler);
    /** The week's games played, home winning each, its slot completed, and the contest settled as its slots stand. */
    const finishWeek = async (week: typeof week1, games: typeof season.week1.games) => {
      await playGames(season.event.id, games.map((game) => game.id));
      await setSlotStatusByHand(prisma, [expectDefined(week).seasonSlotId], SeasonSlotStatus.COMPLETED, admin);
      await asJobUnit(() => settlement.settleContest(contest.id, { settleAt: new Date() }));
    };
    /** Each entry's saved picks by week as [result, points, the saved team is the one picked], and its saved week rows as [week, outcome, lives lost by then]. */
    const saved = async () => {
      const weekOf = (slotId: string) => stored.coveredSlots.findIndex((slot) => slot.contestSeasonSlotId === slotId) + 1;
      const [picks, weeks] = await Promise.all([
        prisma.contestEntryRoundMatchPrediction.findMany({ where: { contestEntry: { contestId: contest.id } }, select: { contestEntryId: true, sportEventRoundMatchId: true, sportEventParticipantId: true, settledResult: true, settledPoints: true, settledSportEventParticipantId: true } }),
        prisma.contestEntrySlotStanding.findMany({ where: { contestId: contest.id }, select: { contestEntryId: true, contestSeasonSlotId: true, survivorWeek: { select: { outcome: true, livesLost: true } } } }),
      ]);
      const week1Game = firstGame(season.week1).id;
      return Object.fromEntries([alice, bob].map((entryId) => [entryId === alice ? 'alice' : 'bob', {
        // Week 1's pick first.
        picks: picks.filter((pick) => pick.contestEntryId === entryId)
          .map((pick) => ({ week: pick.sportEventRoundMatchId === week1Game ? 1 : 2, pick }))
          .sort((left, right) => left.week - right.week)
          .map(({ pick }) => [pick.settledResult, pick.settledPoints, pick.settledResult === null ? null : pick.settledSportEventParticipantId === pick.sportEventParticipantId]),
        weeks: weeks.filter((week) => week.contestEntryId === entryId)
          .map((week) => [weekOf(week.contestSeasonSlotId), week.survivorWeek?.outcome ?? null, week.survivorWeek?.livesLost ?? null])
          .sort((left, right) => Number(left[0]) - Number(right[0])),
      }]));
    };
    /** The named week's results revision raised and the contest settled again, as a correction or a root admin's Re-settle does (#4553). */
    const resettleWeek = async (week: typeof week1) => {
      await raiseSlotResultsRevision(prisma, [expectDefined(week).seasonSlotId]);
      return asJobUnit(() => settlement.settleContest(contest.id, { settleAt: new Date() }));
    };
    /** Whether the contest is due on the named week, as the week's settle job lists it and its close counts it. */
    const dueOn = async (week: typeof week1) => {
      const seasonSlotId = expectDefined(week).seasonSlotId;
      const { resultsRevision } = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: seasonSlotId }, select: { resultsRevision: true } });
      const slot = { seasonSlotId, resultsRevision, finished: true };
      const contests = integrationAdapters().contests;
      const listed = (await contests.findDueOnSeasonSlot(slot)).map((due) => due.id);
      // The count is of the same contests as the list (the season's other contests among them).
      expect(await contests.countDueOnSeasonSlot(slot)).toBe(listed.length);
      return listed.includes(contest.id);
    };
    /** The contest as stored: its status, the week it ended on, and each entry's final place and weeks survived. */
    const ending = async () => {
      const row = await prisma.contest.findUniqueOrThrow({ where: { id: contest.id }, select: { status: true, endedEarlyOnContestSeasonSlotId: true } });
      const places = await prisma.contestEntryStanding.findMany({ where: { contestId: contest.id }, select: { contestEntryId: true, displayPosition: true, survivor: { select: { weeksSurvived: true } } } });
      return {
        status: row.status,
        endedOn: row.endedEarlyOnContestSeasonSlotId === null ? null : stored.coveredSlots.findIndex((slot) => slot.contestSeasonSlotId === row.endedEarlyOnContestSeasonSlotId) + 1,
        places: Object.fromEntries(places.map((place) => [place.contestEntryId === alice ? 'alice' : 'bob', [place.displayPosition, place.survivor?.weeksSurvived]])),
      };
    };
    return { week1, week2, games: { week1: season.week1.games, week2: season.week2.games }, finishWeek, resettleWeek, dueOn, saved, ending };
  }

  it('saves week 2 when it finishes first, then saves it again when week 1 finishes and puts Bob out: his week 2 pick is no longer saved CORRECT and his week 2 row goes', async () => {
    const { week1, week2, games, finishWeek, saved } = await survivorOverTwoWeeks();

    await finishWeek(week2, games.week2);
    expect(await saved()).toEqual({
      alice: { picks: [[null, null, null], ['CORRECT', null, true]], weeks: [[2, 'SURVIVED', 0]] },
      bob: { picks: [[null, null, null], ['CORRECT', null, true]], weeks: [[2, 'SURVIVED', 0]] },
    });

    await finishWeek(week1, games.week1);
    expect(await saved()).toEqual({
      alice: { picks: [['CORRECT', null, true], ['CORRECT', null, true]], weeks: [[1, 'SURVIVED', 0], [2, 'SURVIVED', 0]] },
      bob: { picks: [['BUSTED', null, true], [null, null, null]], weeks: [[1, 'ELIMINATED', 1]] },
    });
  });

  it('leaves week 2 with no row when week 1 finishes after it and puts every entry out, so no week 2 row says SURVIVED beside a pick no longer saved', async () => {
    const { week1, week2, games, finishWeek, saved } = await survivorOverTwoWeeks(AWAY_SIDE);
    await finishWeek(week2, games.week2);
    expect((await saved())['alice']).toEqual({ picks: [[null, null, null], ['CORRECT', null, true]], weeks: [[2, 'SURVIVED', 0]] });

    await finishWeek(week1, games.week1);
    expect(await saved()).toEqual({
      alice: { picks: [['BUSTED', null, true], [null, null, null]], weeks: [[1, 'ELIMINATED', 1]] },
      bob: { picks: [['BUSTED', null, true], [null, null, null]], weeks: [[1, 'ELIMINATED', 1]] },
    });
  });

  it('ends on week 1, which leaves Alice alone, and keeps that week as its end: week 2 finishing and a Re-settle of it save nothing, and the contest is never due on week 2 (#4625, #4553)', async () => {
    const { week1, week2, games, finishWeek, resettleWeek, dueOn, saved, ending } = await survivorOverTwoWeeks();
    await finishWeek(week1, games.week1);

    const ended = { status: ContestStatus.COMPLETED, endedOn: 1, places: { alice: ['1', 1], bob: ['2', 0] } };
    expect(await ending()).toEqual(ended);
    const picksAndWeeks = await saved();
    expect(picksAndWeeks).toEqual({
      alice: { picks: [['CORRECT', null, true], [null, null, null]], weeks: [[1, 'SURVIVED', 0]] },
      bob: { picks: [['BUSTED', null, true], [null, null, null]], weeks: [[1, 'ELIMINATED', 1]] },
    });

    await finishWeek(week2, games.week2);
    // Covered, finished and never taken in, yet none of its weeks: the week's settle job lists no contest and its close counts none.
    expect(await dueOn(week2)).toBe(false);
    await resettleWeek(week2);
    expect([await ending(), await saved()]).toEqual([ended, picksAndWeeks]);
    expect(await dueOn(week2)).toBe(false);

    // Week 1, which it played, is due again once its results are corrected, and settled again it keeps its end.
    await resettleWeek(week1);
    expect([await ending(), await saved(), await dueOn(week1)]).toEqual([ended, picksAndWeeks, false]);
  });
});
