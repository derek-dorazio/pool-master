import {
  acceptInvitation,
  autoAssignEventSlotPrices,
  autoAssignEventSlotTiers,
  createContest,
  enterContest,
  generateInviteLink,
  getContest,
  getContestEntryStanding,
  getContestLeaderboard,
  getEventBracket,
  getGamePicks,
  getPickEmLeaderboard,
  openContest,
  getEvent,
  releaseEvent,
  saveGamePicks,
  submitGamePicks,
  updateEvent,
} from '@poolmaster/contract/sdk';
import type { HeadToHeadEvent } from '@poolmaster/test-data-documents';
import {
  LeaderboardKind,
  ContestEntryStatus,
  ContestStatus,
  isAtPlace,
  PickEmMode,
  PickOutcome,
  ContestType,
  Sport,
} from '@poolmaster/shared/domain';
import {
  GamePicksResponseSchema,
  PickEmLeaderboardResponseSchema,
  SportEventBracketResponseSchema,
  type PickEmLeaderboardResponse,
} from '@poolmaster/shared/dto';
import { buildLeagueWithCommissioner, buildRegisteredUser, promoteToRootAdmin, contestTemplateFor, setEventSlotsStatus } from './builders';
import {
  cleanupFunctionalData,
  disconnectFunctionalPrisma,
  expectFunctionalError,
  getFunctionalPrisma,
} from './setup';
import { entrySlotIdOf } from '../support/entry-slots';
import { standingSlotOfEventRow } from '../support/contest-rows';
import { expectDefined } from '../support/expect-defined';
import { expectEntryStanding } from '../support/expect-entry-standing';
import { unlinkContestsFromSportEvents } from '../support/contest-event-links';
import { standardPricingFor } from './standard-pricing';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { sportRowKeys } from '../support/sport-rows';
import { dtoSideTeam } from '../support/match-requests';
import { unmappedSlotFor } from '../support/sync-slots';
import { deleteTestDataLeagues, headToHeadSeason, loadedEventId, testDataCalendar, testDataLeague, weekGameKey, weekOfGames, type TestDataLeague, type TestHeadToHeadSeason } from '../support/test-data-league';
import { tierSetSlotPath } from './tier-set-slot';

// A two-week confidence pick'em season end to end over HTTP (#717). An admin releases two weeks,
// each an eight-team basketball event whose four first-round games are the week (its later
// rounds are called off), the fourth game the last to kick off and so the week's tiebreaker game.
// A commissioner runs a CONFIDENCE pick'em contest over both weeks, and three teams enter.
//
// Week 1: all three teams submit, each with a tiebreaker (one is first refused for leaving it
// out). The results go in, a lost pick scoring nothing; the leaderboard shows the live points,
// unsettled and with no winner. Two teams finish level on points and the tiebreaker, the last
// game's total points, separates them. The week completes and settles: its winner is frozen and
// the contest stays ACTIVE for week 2.
//
// Week 2: two teams submit; the third leaves its week in draft past kickoff, scoring nothing for
// it. One game is a tie, which scores nobody. The week completes: the contest is COMPLETED with
// each team's season total the sum of its weeks, and a result corrected afterwards changes
// nothing.
//
// Every date is fixed in 2099, so the server's real clock never reaches either week: the admin
// starts and completes each by status, and a game's recorded result is what kicks it off.

const RUN = `pick-em-season-${Date.now()}`;
const TEAMS = ['Duke', 'Vermont', 'Houston', 'Texas', 'Purdue', 'Akron', 'Baylor', 'Colgate'];

const created = { sportEventIds: new Set<string>() };

async function cleanup(): Promise<void> {
  const db = getFunctionalPrisma();
  const eventIds = [...created.sportEventIds];
  if (eventIds.length) {
    await db.contestEntryRoundMatchPrediction.deleteMany({ where: { sportEventRoundMatch: { sportEventId: { in: eventIds } } } });
    await unlinkContestsFromSportEvents(db, eventIds);
  }
  await deleteTestDataLeagues(db);
}

afterAll(async () => {
  await cleanupFunctionalData();
  await cleanup();
  await disconnectFunctionalPrisma();
});

type Client = Awaited<ReturnType<typeof buildRegisteredUser>>['client'];
type Side = 'home' | 'away';

/** The loaded week released, with what the test picks and plays its games by. */
async function releasedWeek(a: Client, league: TestDataLeague, season: TestHeadToHeadSeason, week: HeadToHeadEvent) {
  const eventId = await loadedEventId(a, league, week.externalId);
  created.sportEventIds.add(eventId);
  // The admin holds the week's automatic lifecycle, so it starts and completes by status, as the test moves it.
  expect((await updateEvent({ throwOnError: false, client: a, path: { eventId }, body: { autoLifecycleEnabled: false } })).response?.status).toBe(200);
  // Release asks every event for its roster setup too: tiers and prices.
  expect((await autoAssignEventSlotTiers({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: { tierSize: 2 } })).response?.status).toBe(200);
  expect((await autoAssignEventSlotPrices({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: await standardPricingFor(a) })).response?.status).toBe(200);
  const released = await releaseEvent({ throwOnError: false, client: a, path: { eventId } });
  expect([released.error, (await getEvent({ client: a, path: { eventId } })).data.event.status]).toEqual([undefined, 'SCHEDULED']);

  const bracket = expectMatchesSchema(SportEventBracketResponseSchema, (await getEventBracket({ client: a, path: { eventId } })).data).matches;
  const game = (matchNumber: number) => expectDefined(bracket.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber })), `game ${matchNumber}`);
  /** A confidence pick of game `matchNumber`'s home or away team. */
  const pick = (matchNumber: number, side: Side, confidence: number) => ({
    sportEventRoundMatchId: game(matchNumber).id,
    sportEventParticipantId: expectDefined(dtoSideTeam(game(matchNumber), side === 'home' ? 2 : 1)),
    confidence,
  });
  /** The feed states game `matchNumber` final: `side` wins it, by `winnerScore` to `loserScore`; level scores are a tie. */
  const result = async (matchNumber: number, side: Side, winnerScore = 70, loserScore = 60) => {
    const [homeScore, awayScore] = side === 'home' ? [winnerScore, loserScore] : [loserScore, winnerScore];
    await season.play(a, [{ eventExternalId: week.externalId, gameExternalId: weekGameKey(week.externalId, matchNumber), final: { homeScore, awayScore } }]);
  };
  return { eventId, gameId: (matchNumber: number) => game(matchNumber).id, pick, result };
}

describe('SDK Functional: a pick\'em season (#717)', () => {
  it('settles two confidence weeks, each with its weekly winner decided by points then the last game\'s tiebreaker, and completes the contest on season totals summed over the weeks that no later result correction moves', async () => {
    const db = getFunctionalPrisma();
    // The migration's reference row, restored in case an earlier suite cleared the sports table.
    await db.sport.upsert({
      where: { sport: Sport.BASKETBALL },
      create: { sport: Sport.BASKETBALL, ...sportRowKeys(Sport.BASKETBALL) },
      update: {},
    });
    const admin = await buildRegisteredUser({ displayName: 'Season Director' });
    await promoteToRootAdmin(admin);
    const a = admin.client;

    // --- Two released weeks of four games -----------------------------------------------------
    const conference = await testDataLeague(db, { sport: Sport.BASKETBALL, name: `Season Conference ${RUN}` });
    const { key: slotKey } = await unmappedSlotFor(db, { sportLeagueId: conference.sportLeagueId, seasonIds: [conference.seasonId], canEndTied: true });
    const calendar = testDataCalendar();
    // Each week's games 1 to 4: Duke-Vermont, Houston-Texas, Purdue-Akron, Baylor-Colgate, the home team first, game 4 the last to kick off.
    const described = [
      weekOfGames({ externalId: 'Season Week 1', name: `Season Week 1 ${RUN}`, slotKey, teams: TEAMS, kickoffs: [calendar.at(0, 17), calendar.at(0, 20), calendar.at(1, 17), calendar.at(2, 0, 15)] }),
      weekOfGames({ externalId: 'Season Week 2', name: `Season Week 2 ${RUN}`, slotKey, teams: TEAMS, kickoffs: [calendar.at(7, 17), calendar.at(7, 20), calendar.at(8, 17), calendar.at(9, 0, 15)] }),
    ] as const;
    const season = headToHeadSeason(conference, calendar, { teams: TEAMS.map((team) => ({ externalId: team, name: `${team} ${RUN}` })), events: described });
    await season.load(a);
    const week1 = await releasedWeek(a, conference, season, described[0]);
    const week2 = await releasedWeek(a, conference, season, described[1]);

    // --- A confidence pick'em contest over both weeks, entered by three teams ------------------
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Season Commissioner', leagueName: `Season Pool ${RUN}` });
    const join = async (displayName: string) => {
      const member = await buildRegisteredUser({ displayName });
      const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
      await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });
      return member;
    };
    const alice = commissioner;
    const bob = await join('Season Bob');
    const cara = await join('Season Cara');
    const contest = await createContest({
      throwOnError: false,
      client: alice.client,
      path: { id: league.id },
      body: {
        name: `Season Confidence ${RUN}`,
        sportEventIds: [week1.eventId, week2.eventId],
        templateId: await contestTemplateFor([week1.eventId, week2.eventId], ContestType.PICK_EM),
        contestType: ContestType.PICK_EM,
        configuration: {
          contestType: ContestType.PICK_EM,
          mode: PickEmMode.CONFIDENCE,
          maxEntriesPerSquad: 1,
        },
      },
    });
    expect([contest.error, contest.response?.status]).toEqual([undefined, 201]);
    const contestId = expectDefined(contest.data).contest.id;
    expect((await openContest({ client: alice.client, path: { id: league.id, contestId } })).data.contest.status).toBe(ContestStatus.OPEN);
    const entryOf = async (client: Client) => expectDefined((await enterContest({ client, path: { contestId } })).data).entry.id;
    const entries = { alice: await entryOf(alice.client), bob: await entryOf(bob.client), cara: await entryOf(cara.client) };
    const path = (week: { eventId: string }, entryId: string) => ({ contestId, entryId, contestSeasonSlotId: entrySlotIdOf(expectDefined(contest.data).contest, week.eventId) });
    const contestStatus = async () => expectDefined((await getContest({ client: bob.client, path: { contestId } })).data).contest.status;

    const leaderboard = async (): Promise<PickEmLeaderboardResponse> => {
      const read = await getPickEmLeaderboard({ throwOnError: false, client: cara.client, path: { contestId } });
      expect([read.error, read.response?.status]).toEqual([undefined, 200]);
      return expectMatchesSchema(PickEmLeaderboardResponseSchema, read.data);
    };
    /**
     * Each entry's season place and total, then for each week its points, place and whether it won
     * it, keyed by entry: entries sharing a place have no order between them.
     */
    const board = async () => Object.fromEntries((await leaderboard()).entries.map((entry) => [entry.entryId, [
      entry.displayPosition, entry.totalPoints,
      entry.weeks.map((week) => [week.points, week.displayPosition, week.weeklyWinner]),
    ]]));
    /** Each week's started and settled flags, its winners and how many entries hold a place. */
    const weeks = async () => (await leaderboard()).weeks.map((week) => [week.sportEventId, week.started, week.settled, week.winnerEntryIds, week.placedEntryCount]);

    // --- Week 1: each team picks all four games and gives its tiebreaker ------------------------
    // Alice: Duke 4, Houston 3, Purdue 2, Colgate 1; tiebreaker 140.
    const aliceWeek1 = expectMatchesSchema(GamePicksResponseSchema, (await saveGamePicks({
      client: alice.client,
      path: path(week1, entries.alice),
      body: { picks: [week1.pick(1, 'home', 4), week1.pick(2, 'home', 3), week1.pick(3, 'home', 2), week1.pick(4, 'away', 1)], tiebreakerValue: 140 },
    })).data);
    expect(aliceWeek1).toMatchObject({ mode: PickEmMode.CONFIDENCE, gameCount: 4, pickedCount: 4, tiebreakerMatchId: week1.gameId(4), tiebreakerValue: 140, canSubmit: true });
    expect((await submitGamePicks({ client: alice.client, path: path(week1, entries.alice) })).data.status).toBe(ContestEntryStatus.SUBMITTED);
    // Bob: Duke 3, Houston 4, Purdue 1, Colgate 2; tiebreaker 125.
    await saveGamePicks({
      client: bob.client,
      path: path(week1, entries.bob),
      body: { picks: [week1.pick(1, 'home', 3), week1.pick(2, 'home', 4), week1.pick(3, 'home', 1), week1.pick(4, 'away', 2)], tiebreakerValue: 125 },
    });
    expect((await submitGamePicks({ client: bob.client, path: path(week1, entries.bob) })).data.status).toBe(ContestEntryStatus.SUBMITTED);
    // Cara: Vermont 4, Houston 1, Akron 3, Baylor 2; she forgets her tiebreaker at first.
    const caraWeek1 = expectMatchesSchema(GamePicksResponseSchema, (await saveGamePicks({
      client: cara.client,
      path: path(week1, entries.cara),
      body: { picks: [week1.pick(1, 'away', 4), week1.pick(2, 'home', 1), week1.pick(3, 'away', 3), week1.pick(4, 'home', 2)] },
    })).data);
    expect(caraWeek1).toMatchObject({ pickedCount: 4, tiebreakerMatchId: week1.gameId(4), tiebreakerValue: null, canSubmit: false });
    expectFunctionalError(await submitGamePicks({ throwOnError: false, client: cara.client, path: path(week1, entries.cara) }), { status: 409, code: 'PREDICTION_TIEBREAKER_MISSING' });
    await saveGamePicks({ client: cara.client, path: path(week1, entries.cara), body: { picks: [], tiebreakerValue: 150 } });
    expect((await submitGamePicks({ client: cara.client, path: path(week1, entries.cara) })).data.status).toBe(ContestEntryStatus.SUBMITTED);

    // Before kickoff no week has started: nobody has points or a place.
    expect(await weeks()).toEqual([[week1.eventId, false, false, [], 0], [week2.eventId, false, false, [], 0]]);
    expect(await board()).toEqual({
      [entries.alice]: [null, 0, [[null, null, false], [null, null, false]]],
      [entries.bob]: [null, 0, [[null, null, false], [null, null, false]]],
      [entries.cara]: [null, 0, [[null, null, false], [null, null, false]]],
    });

    // --- Week 1 kicks off ---------------------------------------------------------------------------
    expect((await setEventSlotsStatus(a, week1.eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
    expect(await contestStatus()).toBe(ContestStatus.ACTIVE);
    // A pick'em pool has its own leaderboard: the roster one refuses it.
    expectFunctionalError(await getContestLeaderboard({ throwOnError: false, client: bob.client, path: { contestId } }), { status: 400, code: 'CONTEST_FORMAT_MISMATCH' });
    // The tiebreaker can still change until the tiebreaker game kicks off: Bob moves his to 120.
    const bobRetuned = await saveGamePicks({ throwOnError: false, client: bob.client, path: path(week1, entries.bob), body: { picks: [], tiebreakerValue: 120 } });
    expect([bobRetuned.error, bobRetuned.data?.tiebreakerValue]).toEqual([undefined, 120]);

    // Games 1 to 3: Duke and Houston win, Akron upsets Purdue.
    await week1.result(1, 'home');
    await week1.result(2, 'home');
    await week1.result(3, 'away');
    // Live, unsettled and with no winner: Alice 4 + 3, Bob 3 + 4, Cara 1 + 3; nobody has scored game 4 yet.
    expect(await weeks()).toEqual([[week1.eventId, true, false, [], 3], [week2.eventId, false, false, [], 0]]);
    expect(await board()).toEqual({
      [entries.alice]: ['T1', 7, [[7, 'T1', false], [null, null, false]]],
      [entries.bob]: ['T1', 7, [[7, 'T1', false], [null, null, false]]],
      [entries.cara]: ['3', 4, [[4, '3', false], [null, null, false]]],
    });
    // Alice's lost pick on Purdue scores nothing.
    const aliceLive = expectMatchesSchema(GamePicksResponseSchema, (await getGamePicks({ client: alice.client, path: path(week1, entries.alice) })).data);
    const aliceOutcome = (matchNumber: number) => expectDefined(aliceLive.games.find((game) => isAtPlace(game, { roundNumber: 1, matchNumber }))).pick;
    expect(aliceOutcome(1)).toMatchObject({ outcome: PickOutcome.CORRECT, points: 4 });
    expect(aliceOutcome(3)).toMatchObject({ outcome: PickOutcome.BUSTED, points: 0 });
    expect(aliceOutcome(4)).toMatchObject({ outcome: PickOutcome.PENDING, points: null });

    // Game 4, the tiebreaker game: Baylor beats Colgate 70 to 66, a total of 136. Its tiebreaker is now locked.
    await week1.result(4, 'home', 70, 66);
    expectFunctionalError(
      await saveGamePicks({ throwOnError: false, client: bob.client, path: path(week1, entries.bob), body: { picks: [], tiebreakerValue: 136 } }),
      { status: 409, code: 'CONTEST_ENTRY_LOCKED' },
    );
    // Alice and Bob are level on 7; Alice's 140 is 4 away from 136, Bob's 120 is 16 away. Cara adds Baylor's 2.
    expect(await weeks()).toEqual([[week1.eventId, true, false, [], 3], [week2.eventId, false, false, [], 0]]);
    expect(await board()).toEqual({
      [entries.alice]: ['T1', 7, [[7, '1', false], [null, null, false]]],
      [entries.bob]: ['T1', 7, [[7, '2', false], [null, null, false]]],
      [entries.cara]: ['3', 6, [[6, '3', false], [null, null, false]]],
    });

    // --- Week 1 completes and settles; the contest goes on --------------------------------------
    expect((await setEventSlotsStatus(a, week1.eventId, 'COMPLETED')).data.event.status).toBe('COMPLETED');
    expect(await contestStatus()).toBe(ContestStatus.ACTIVE);
    expect(await weeks()).toEqual([[week1.eventId, true, true, [entries.alice], 3], [week2.eventId, false, false, [], 0]]);
    // The season places are by total points only: the week's tiebreaker does not split Alice and Bob there.
    expect(await board()).toEqual({
      [entries.alice]: ['T1', 7, [[7, '1', true], [null, null, false]]],
      [entries.bob]: ['T1', 7, [[7, '2', false], [null, null, false]]],
      [entries.cara]: ['3', 6, [[6, '3', false], [null, null, false]]],
    });
    const frozenWeek1 = await db.contestEntrySlotStanding.findMany({ where: { contestId, contestSeasonSlotId: await standingSlotOfEventRow(db, contestId, week1.eventId) }, orderBy: { position: 'asc' } });
    expect(frozenWeek1.map((standing) => [standing.contestEntryId, standing.totalScore, standing.position, standing.displayPosition])).toEqual([
      [entries.alice, 7, 1, '1'],
      [entries.bob, 7, 2, '2'],
      [entries.cara, 6, 3, '3'],
    ]);
    expect(await db.contestEntryStanding.count({ where: { contestId } })).toBe(0);

    // --- Week 2: Alice and Bob submit; Cara leaves hers in draft -------------------------------
    // Alice: Duke 1, Houston 4, Purdue 3, Baylor 2; tiebreaker 100.
    await saveGamePicks({
      client: alice.client,
      path: path(week2, entries.alice),
      body: { picks: [week2.pick(1, 'home', 1), week2.pick(2, 'home', 4), week2.pick(3, 'home', 3), week2.pick(4, 'home', 2)], tiebreakerValue: 100 },
    });
    expect((await submitGamePicks({ client: alice.client, path: path(week2, entries.alice) })).data.status).toBe(ContestEntryStatus.SUBMITTED);
    // Bob: Duke 4, Texas 3, Akron 1, Colgate 2; tiebreaker 115.
    await saveGamePicks({
      client: bob.client,
      path: path(week2, entries.bob),
      body: { picks: [week2.pick(1, 'home', 4), week2.pick(2, 'away', 3), week2.pick(3, 'away', 1), week2.pick(4, 'away', 2)], tiebreakerValue: 115 },
    });
    expect((await submitGamePicks({ client: bob.client, path: path(week2, entries.bob) })).data.status).toBe(ContestEntryStatus.SUBMITTED);
    // Cara picks two games and never submits.
    expect((await saveGamePicks({
      client: cara.client, path: path(week2, entries.cara), body: { picks: [week2.pick(1, 'home', 4), week2.pick(2, 'home', 3)] },
    })).data.status).toBe(ContestEntryStatus.DRAFT);

    expect((await setEventSlotsStatus(a, week2.eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
    // Still in draft at the week's first kickoff, Cara's week can no longer change or be submitted.
    expectFunctionalError(
      await saveGamePicks({ throwOnError: false, client: cara.client, path: path(week2, entries.cara), body: { picks: [week2.pick(3, 'home', 2)], tiebreakerValue: 110 } }),
      { status: 409, code: 'CONTEST_ENTRY_LOCKED' },
    );

    // Duke wins game 1; game 2 ends level at 75, as a score feed reports a tie (no admin route
    // records a draw in a knockout), so neither pick on it scores; Purdue wins game 3; Colgate
    // wins game 4, 60 to 50, a total of 110.
    await week2.result(1, 'home');
    await week2.result(2, 'home', 75, 75);
    await week2.result(3, 'home');
    await week2.result(4, 'away', 60, 50);
    // Alice: Duke 1 + Purdue 3. Bob: Duke 4 + Colgate 2. Cara's draft week scores nothing.
    expect(await weeks()).toEqual([[week1.eventId, true, true, [entries.alice], 3], [week2.eventId, true, false, [], 2]]);
    expect(await board()).toEqual({
      [entries.bob]: ['1', 13, [[7, '2', false], [6, '1', false]]],
      [entries.alice]: ['2', 11, [[7, '1', true], [4, '2', false]]],
      [entries.cara]: ['3', 6, [[6, '3', false], [null, null, false]]],
    });
    // Each week's cell counts the picks that came true and names the ones that did not; the board
    // opens on week 2, carrying each entry's picks on its games, all of them kicked off.
    const liveBoard = await leaderboard();
    expect(liveBoard.currentWeekId).toBe(entrySlotIdOf(expectDefined(contest.data).contest, week2.eventId));
    const team = (name: string) => ({ teamName: `${name} ${RUN}` });
    expect(Object.fromEntries(liveBoard.entries.map((entry) => [entry.entryId, entry.weeks.map((week) => [week.correctPickCount, week.missedPicks])]))).toEqual({
      [entries.alice]: [[2, [team('Purdue'), team('Colgate')]], [2, [team('Houston'), team('Baylor')]]],
      [entries.bob]: [[2, [team('Purdue'), team('Colgate')]], [2, [team('Texas'), team('Akron')]]],
      [entries.cara]: [[3, [team('Vermont')]], [null, []]],
    });
    expect(Object.fromEntries(liveBoard.entries.map((entry) => [entry.entryId, entry.currentWeekPicks.map((pick) => [pick.sportEventRoundMatchId, pick.outcome])]))).toEqual({
      [entries.alice]: [[week2.gameId(1), 'CORRECT'], [week2.gameId(2), 'BUSTED'], [week2.gameId(3), 'CORRECT'], [week2.gameId(4), 'BUSTED']],
      [entries.bob]: [[week2.gameId(1), 'CORRECT'], [week2.gameId(2), 'BUSTED'], [week2.gameId(3), 'BUSTED'], [week2.gameId(4), 'CORRECT']],
      // Cara's week is still a draft, which counts for nothing, so none of its picks show.
      [entries.cara]: [],
    });
    // Alice's row opened on each week: the settled one from what its settle saved, the live one off the board.
    const aliceRow = async (week: { eventId: string }) => {
      const { contestSeasonSlotId, ...rowPath } = path(week, entries.alice);
      const opened = expectEntryStanding((await getContestEntryStanding({ client: bob.client, path: rowPath, query: { contestSeasonSlotId } })).data);
      if (opened.picks.kind !== LeaderboardKind.PICK_EM) throw new Error("expected a pick'em week");
      return [opened.standing, opened.slotResult?.totalText, opened.picks.picks.map((pick) => pick.outcome)];
    };
    const correctSoFar = { kind: LeaderboardKind.PICK_EM, correctPickCount: 4 };
    expect(await aliceRow(week1)).toEqual([correctSoFar, '7', ['CORRECT', 'CORRECT', 'BUSTED', 'BUSTED']]);
    expect(await aliceRow(week2)).toEqual([correctSoFar, '4', ['CORRECT', 'BUSTED', 'CORRECT', 'BUSTED']]);

    // --- Week 2 completes: the last week, so the season settles and the contest completes ------
    expect((await setEventSlotsStatus(a, week2.eventId, 'COMPLETED')).data.event.status).toBe('COMPLETED');
    expect(await contestStatus()).toBe(ContestStatus.COMPLETED);
    const finalBoard = {
      [entries.bob]: ['1', 13, [[7, '2', false], [6, '1', true]]],
      [entries.alice]: ['2', 11, [[7, '1', true], [4, '2', false]]],
      [entries.cara]: ['3', 6, [[6, '3', false], [null, null, false]]],
    };
    expect(await weeks()).toEqual([[week1.eventId, true, true, [entries.alice], 3], [week2.eventId, true, true, [entries.bob], 2]]);
    expect(await board()).toEqual(finalBoard);
    const settled = await leaderboard();
    expect(settled.entries.map((entry) => [entry.entryId, entry.position, entry.weeks.map((week) => week.submitted)])).toEqual([
      [entries.bob, 1, [true, true]],
      [entries.alice, 2, [true, true]],
      [entries.cara, 3, [true, false]],
    ]);
    // Each season total is the sum of its weeks.
    for (const entry of settled.entries) {
      expect(entry.totalPoints).toBe(entry.weeks.reduce((sum, week) => sum + (week.points ?? 0), 0));
    }
    const frozenSeason = await db.contestEntryStanding.findMany({ where: { contestId }, orderBy: { position: 'asc' } });
    expect(frozenSeason.map((standing) => [standing.contestEntryId, standing.totalScore, standing.position, standing.displayPosition])).toEqual([
      [entries.bob, 13, 1, '1'],
      [entries.alice, 11, 2, '2'],
      [entries.cara, 6, 3, '3'],
    ]);

    // --- A result corrected after settlement changes nothing ------------------------------------
    // Week 1's game 3 goes to Purdue after all: live, Alice would gain 2 and Bob 1, and Cara lose 3.
    await week1.result(3, 'home');
    expect(await contestStatus()).toBe(ContestStatus.COMPLETED);
    expect(await board()).toEqual(finalBoard);
    const frozenWeek1After = await db.contestEntrySlotStanding.findMany({ where: { contestId, contestSeasonSlotId: await standingSlotOfEventRow(db, contestId, week1.eventId) }, orderBy: { position: 'asc' } });
    expect(frozenWeek1After.map((standing) => [standing.contestEntryId, standing.totalScore, standing.displayPosition])).toEqual([
      [entries.alice, 7, '1'],
      [entries.bob, 7, '2'],
      [entries.cara, 6, '3'],
    ]);
  // Each result is a load of the Season's documents and its sync jobs, a dozen in all.
  }, 90_000);
});
