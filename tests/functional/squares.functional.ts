import { gameOneScores } from '../support/game-results';
import {
  acceptInvitation,
  autoAssignEventSlotPrices,
  autoAssignEventSlotTiers,
  claimSquaresBox,
  clearSquaresBox,
  createContest,
  drawSquaresNumbers,
  enterContest,
  generateInviteLink,
  getContest,
  getEventSchedule,
  getSquaresBoard,
  listContestConfigTemplates,
  getContestConfiguration,
  getChosenGameChoices,
  getContestOfferingAtSlot,
  getCreateContestSetUp,
  openContest,
  releaseEvent,
  updateContestConfiguration,
  updateEvent,
  saveGameSideLine,
  type Client,
} from '@poolmaster/contract/sdk';
import { ContestFormat, ContestStatus, HomeAway, LeagueOfferRefusal, PeriodUnit, ContestType, Sport } from '@poolmaster/shared/domain';
import { ContestOfferingAtSlotResponseSchema, SquaresBoardResponseSchema } from '@poolmaster/shared/dto';
import { buildLeagueWithCommissioner, buildRegisteredUser, contestTemplateFor, copyOfSeededTemplate, promoteToRootAdmin, setEventSlotsStatus } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { chosenGameChoicesSchema } from '../support/registered-schema';
import { sportRowKeys } from '../support/sport-rows';
import { sideLinesOf, withHomeAwayRead } from '../support/match-requests';
import { squaresGameIdOf } from './squares-games';
import { setUpStartsOf } from '../support/set-up-starts';
import { tierSetSlotPath } from './tier-set-slot';
import { unmappedSlotFor, type TestSlotPeriods } from '../support/sync-slots';
import { deleteTestDataLeagues, headToHeadSeason, loadedEventId, testDataCalendar, testDataLeague, weekGameKey, weekOfGames } from '../support/test-data-league';

// Squares end to end over HTTP (#711): a title game loads as test data documents into a league of
// the test's own, on a postseason slot that takes squares, still to play. A commissioner runs a
// squares contest on it from a copy of the NFL's squares preset, two members claim boxes, the
// commissioner draws the numbers, a root admin keeps the scoreboard quarter by quarter, the feed
// states the final, and the contest settles with the game: each quarter's box wins, and the
// entries are placed by the quarters they won. The NFL's own preset on its own Super Bowl, and the
// colleges' on their finals, are the season suite's.

const RUN = `squares-${Date.now()}`;
/** Why a root admin enters a period score on a fed game: the feed states a game's periods only with its final. */
const SCOREBOARD_NOTE = 'Kept from the broadcast until the feed states the final.';
let titleGames = 0;

afterAll(async () => {
  await cleanupFunctionalData();
  await deleteTestDataLeagues(getFunctionalPrisma());
  await disconnectFunctionalPrisma();
});

/**
 * A title game still to play, loaded as test data documents into a league of the test's own on a
 * postseason slot that takes squares and is played in `periods`, then released: the first of the
 * slot's `games`, the others there so the field fills the league's tiers (`tierSize` teams to a
 * tier, or the league's own split). The suite moves the event's status by hand.
 */
async function titleGame(a: Client, sport: Sport, periods: TestSlotPeriods, { games, tierSize }: { games: number; tierSize?: number }) {
  const db = getFunctionalPrisma();
  // The migration's reference row, restored in case an earlier suite cleared the sports table.
  await db.sport.upsert({ where: { sport }, create: { sport, ...sportRowKeys(sport) }, update: {} });
  titleGames += 1;
  const tag = `${RUN}-${String(titleGames)}`;
  const league = await testDataLeague(db, { sport, name: `Title League ${tag}` });
  const { key: slotKey } = await unmappedSlotFor(db, { sportLeagueId: league.sportLeagueId, seasonIds: [league.seasonId], squaresEligible: true, periods });
  const calendar = testDataCalendar();
  const teams = Array.from({ length: games * 2 }, (_, index) => `team-${String(index + 1)}-${tag}`);
  const title = weekOfGames({ externalId: `title-${tag}`, name: `Title Game ${tag}`, slotKey, teams, kickoffs: Array.from({ length: games }, (_, index) => calendar.at(0, 17 + index)) });
  const season = headToHeadSeason(league, calendar, { teams: teams.map((team) => ({ externalId: team, name: team })), events: [title] });
  await season.load(a);
  const eventId = await loadedEventId(a, league, title.externalId);
  expect((await updateEvent({ throwOnError: false, client: a, path: { eventId }, body: { autoLifecycleEnabled: false } })).response?.status).toBe(200);
  // Release asks every event for its roster setup too: tiers and prices.
  expect((await autoAssignEventSlotTiers({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: tierSize === undefined ? {} : { tierSize } })).response?.status).toBe(200);
  expect((await autoAssignEventSlotPrices({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId) })).response?.status).toBe(200);
  const released = await releaseEvent({ throwOnError: false, client: a, path: { eventId } });
  expect([released.error, released.response?.status]).toEqual([undefined, 200]);
  const [game] = expectDefined((await getEventSchedule({ client: a, path: { eventId } })).data).matches.map(withHomeAwayRead);
  const described = { eventExternalId: title.externalId, gameExternalId: weekGameKey(title.externalId, 1) };
  /** The feed states the final, with each period's points taken from the scoreboard at each period's end. */
  const playFinal = (ends: readonly { homeScore: number; awayScore: number }[]) => {
    const last = expectDefined(ends.at(-1));
    const points = ends.map((end, index) => ({ home: end.homeScore - (ends[index - 1]?.homeScore ?? 0), away: end.awayScore - (ends[index - 1]?.awayScore ?? 0) }));
    return season.play(a, [{ ...described, final: { homeScore: last.homeScore, awayScore: last.awayScore, periods: points } }]);
  };
  return { sportLeagueId: league.sportLeagueId, eventId, game: expectDefined(game), kickOff: () => season.kickOff(a, [described]), playFinal };
}

describe('SDK Functional: Super Bowl squares', () => {
  it('runs a squares contest on the Super Bowl from claiming boxes to settled winners, each quarter\'s box winning', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Squares Director' });
    await promoteToRootAdmin(admin);
    const a = admin.client;

    // --- The title game, not yet played ------------------------------------------------------------
    const { sportLeagueId, eventId, game: superBowl, kickOff, playFinal } = await titleGame(a, Sport.FOOTBALL, { unit: PeriodUnit.QUARTER, count: 4 }, { games: 4 });
    const event = { id: eventId };
    expect([superBowl.status, (await gameOneScores(a, superBowl)).homeScore]).toEqual(['SCHEDULED', null]);

    // --- The league, and a squares contest from the NFL's squares preset ----------------------------
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Squares Commissioner', leagueName: `Squares ${RUN}` });
    const [alice, bob] = await Promise.all(['Squares Alice', 'Squares Bob'].map((displayName) => buildRegisteredUser({ displayName })));
    for (const member of [alice, bob]) {
      const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
      await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });
    }
    // The test's league holds a copy of the NFL's squares preset, as the migration that adds a league seeds one.
    const presetId = await copyOfSeededTemplate([event.id], 'nfl-squares');
    const [preset] = expectDefined((await listContestConfigTemplates({ client: commissioner.client, query: { sportLeagueId } })).data).templates
      .filter((template) => template.contestFormat === ContestFormat.SQUARES);
    expect([preset.id, preset.templateKey, preset.isDefault]).toEqual([presetId, 'nfl-squares', true]);

    // The API lists the Games a squares contest can be played on, the Super Bowl's first and its default (#2050).
    const choices = expectMatchesSchema(chosenGameChoicesSchema, (await getChosenGameChoices({ client: commissioner.client, path: { id: league.id }, query: { sportEventId: event.id, templateId: preset.id } })).data);
    const [{ game: firstChoice }] = choices.games;
    expect(firstChoice).toMatchObject({ sportEventRoundMatchGameId: expectDefined(superBowl.games[0]).id, gameNumber: 1, roundNumber: superBowl.roundNumber });
    expect(choices.defaultSportEventRoundMatchGameId).toBe(firstChoice.sportEventRoundMatchGameId);
    expect(firstChoice.sides.map((side) => side.sportEventParticipantId)).toEqual(superBowl.sides.map((side) => side.sportEventParticipantId));
    // Loaded with a host: the visiting team is named first, as the event's own match has it, and the answers agree.
    expect([firstChoice.isNeutralSite, superBowl.isNeutralSite, firstChoice.sides.map((side) => side.homeAway)]).toEqual([false, false, [HomeAway.AWAY, HomeAway.HOME]]);
    const superBowlGameId = firstChoice.sportEventRoundMatchGameId;
    const contest = await createContest({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: {
        name: `Super Bowl Squares ${RUN}`,
        sportEventIds: [event.id],
        sportEventRoundMatchGameId: superBowlGameId,
        contestType: ContestType.SQUARES,
        templateId: preset.id,
      },
    });
    expect(contest.response?.status).toBe(201);
    const contestId = expectDefined(contest.data).contest.id;
    // A league runs one squares contest on a Game (#3460): a second on the Super Bowl is refused.
    const again = await createContest({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: { name: `Super Bowl Squares Again ${RUN}`, sportEventIds: [event.id], sportEventRoundMatchGameId: superBowlGameId, contestType: ContestType.SQUARES, templateId: preset.id },
    });
    expect([again.response?.status, again.error?.error.code]).toEqual([409, 'CONTEST_ALREADY_RUNNING']);
    // Rules sent as the configuration, as Create contest sends them, are taken as they are: the
    // request's rules union must not strip the box limit while it tries the other contest types.
    // Another league's, since this one already runs squares on the Game.
    const elsewhere = await buildLeagueWithCommissioner({ displayName: 'Squares Second Commissioner', leagueName: `Squares Elsewhere ${RUN}` });
    const configured = await createContest({
      throwOnError: false,
      client: elsewhere.commissioner.client,
      path: { id: elsewhere.league.id },
      body: {
        name: `Configured Squares ${RUN}`,
        sportEventIds: [event.id],
        sportEventRoundMatchGameId: superBowlGameId,
        contestType: ContestType.SQUARES,
        templateId: preset.id,
        configuration: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 7, maxEntriesPerSquad: 1 },
      },
    });
    expect([configured.response?.status, configured.error?.error.message]).toEqual([201, undefined]);
    // A draft is the commissioner's alone.
    expect((await getSquaresBoard({ throwOnError: false, client: alice.client, path: { contestId } })).response?.status).toBe(404);
    expect((await openContest({ client: commissioner.client, path: { id: league.id, contestId } })).data.contest.status).toBe(ContestStatus.OPEN);

    // --- Claiming boxes ------------------------------------------------------------------------------
    const aliceEntry = expectDefined((await enterContest({ client: alice.client, path: { contestId } })).data).entry.id;
    const bobEntry = expectDefined((await enterContest({ client: bob.client, path: { contestId } })).data).entry.id;
    const box = (rowIndex: number, columnIndex: number) => ({ contestId, rowIndex, columnIndex });
    // Alice holds the whole top row, Bob the whole left column but its top box.
    for (let column = 0; column < 10; column += 1) {
      expect((await claimSquaresBox({ throwOnError: false, client: alice.client, path: box(0, column), body: { contestEntryId: aliceEntry } })).response?.status).toBe(200);
    }
    expect((await claimSquaresBox({ throwOnError: false, client: alice.client, path: box(1, 1), body: { contestEntryId: aliceEntry } })).error?.error.code).toBe('SQUARES_BOX_LIMIT_REACHED');
    // Until the draw the commissioner can raise the box limit from the manage page (#2695): Alice
    // then claims an eleventh box, and clears it again.
    const boxLimitPath = { id: league.id, contestId };
    expect(expectDefined((await getContestConfiguration({ client: commissioner.client, path: boxLimitPath })).data).contest.canChangeBoxLimit).toBe(true);
    const raised = await updateContestConfiguration({ throwOnError: false, client: commissioner.client, path: boxLimitPath, body: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 11, maxEntriesPerSquad: 1 } });
    expect(raised.response?.status).toBe(200);
    expect((await claimSquaresBox({ throwOnError: false, client: alice.client, path: box(1, 1), body: { contestEntryId: aliceEntry } })).response?.status).toBe(200);
    expect((await clearSquaresBox({ throwOnError: false, client: alice.client, path: box(1, 1) })).response?.status).toBe(200);
    expect((await claimSquaresBox({ throwOnError: false, client: bob.client, path: box(0, 0), body: { contestEntryId: bobEntry } })).error?.error.code).toBe('SQUARES_BOX_TAKEN');
    expect((await claimSquaresBox({ throwOnError: false, client: bob.client, path: box(1, 0), body: { contestEntryId: aliceEntry } })).response?.status).toBe(403);
    for (let row = 1; row < 10; row += 1) {
      // The commissioner claims Bob's last box for him.
      const claimant = row === 9 ? commissioner.client : bob.client;
      expect((await claimSquaresBox({ throwOnError: false, client: claimant, path: box(row, 0), body: { contestEntryId: bobEntry } })).response?.status).toBe(200);
    }
    // Cleared and claimed again, the box is Bob's as before.
    expect((await clearSquaresBox({ throwOnError: false, client: bob.client, path: box(5, 0) })).response?.status).toBe(200);
    const claimed = expectMatchesSchema(SquaresBoardResponseSchema, (await claimSquaresBox({ client: bob.client, path: box(5, 0), body: { contestEntryId: bobEntry } })).data);
    expect(claimed.boxes).toHaveLength(19);
    // The claim's answer says whom its viewer claims for: Bob, his own entry (#4683).
    expect(claimed.claimOpensOnEntryId).toBe(bobEntry);
    expect([claimed.claimsOpen, claimed.drawOpen, claimed.digits]).toEqual([true, true, null]);

    // The board says which entry can take no more boxes: Bob holds nine of ten; Alice, ten of the eleven allowed since the limit was raised.
    expect(claimed.entries.map((entry) => entry.claimRefusal)).toEqual([null, null]);

    // --- The draw ------------------------------------------------------------------------------------
    expect((await drawSquaresNumbers({ throwOnError: false, client: alice.client, path: { contestId } })).response?.status).toBe(403);
    const drawn = expectMatchesSchema(SquaresBoardResponseSchema, (await drawSquaresNumbers({ client: commissioner.client, path: { contestId } })).data);
    const digits = expectDefined(drawn.digits ?? undefined);
    expect([...digits.rowDigits].sort((left, right) => left - right)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect([drawn.claimsOpen, drawn.drawOpen]).toEqual([false, false]);
    expect(drawn.entries.map((entry) => entry.claimRefusal)).toEqual(['SQUARES_CLAIMING_CLOSED', 'SQUARES_CLAIMING_CLOSED']);
    expect((await drawSquaresNumbers({ throwOnError: false, client: commissioner.client, path: { contestId } })).error?.error.code).toBe('SQUARES_ALREADY_DRAWN');
    // Drawn, the box limit is fixed: the manage page offers no change and the API refuses one.
    expect(expectDefined((await getContestConfiguration({ client: commissioner.client, path: { id: league.id, contestId } })).data).contest.canChangeBoxLimit).toBe(false);
    expectFunctionalError(
      await updateContestConfiguration({ throwOnError: false, client: commissioner.client, path: { id: league.id, contestId }, body: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 12, maxEntriesPerSquad: 1 } }),
      { status: 409, code: 'CONTEST_CONFIGURATION_LOCKED' },
    );
    expect((await claimSquaresBox({ throwOnError: false, client: bob.client, path: box(9, 9), body: { contestEntryId: bobEntry } })).error?.error.code).toBe('SQUARES_CLAIMING_CLOSED');

    // --- The game: three quarters, then the final --------------------------------------------------
    // Scores chosen from the drawn digits: the away team's last digit picks the row, the home team's the column.
    const homeFor = (column: number) => expectDefined(digits.columnDigits[column]);
    const awayFor = (row: number) => expectDefined(digits.rowDigits[row]);
    // Q1 lands in Alice's top row; Q2 in Bob's left column; Q3 in a box nobody holds; the final in Alice's top row.
    const quarters = [
      { periodNumber: 1, homeScore: homeFor(3), awayScore: awayFor(0) },
      { periodNumber: 2, homeScore: 10 + homeFor(0), awayScore: 10 + awayFor(4) },
      { periodNumber: 3, homeScore: 20 + homeFor(5), awayScore: 20 + awayFor(5) },
    ];
    const final = { homeScore: 30 + homeFor(7), awayScore: 40 + awayFor(0) };
    expect((await setEventSlotsStatus(a, event.id, 'IN_PROGRESS')).response?.status).toBe(200);
    // The Super Bowl kicks off, as the feed states it: its lock passes, which closes the board's cutoff (#3078).
    await kickOff();
    // Each quarter goes in as both sides' lines through it, as a root admin keeps the scoreboard
    // (#3284): on a fed game each line is the admin's own entry, so it carries a note.
    for (let through = 1; through <= quarters.length; through += 1) {
      for (const { sideNumber, body } of sideLinesOf(quarters.slice(0, through), SCOREBOARD_NOTE)) {
        expect((await saveGameSideLine({ throwOnError: false, client: a, path: { eventId: event.id, gameId: superBowlGameId, sideNumber }, body })).response?.status).toBe(200);
      }
    }
    // Past each cutoff, a new contest is refused with that cutoff's own code (#1990): squares on the
    // kicked-off game, and any other contest on the event under way.
    expectFunctionalError(await createContest({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: { name: `Late Squares ${RUN}`, sportEventIds: [event.id], sportEventRoundMatchGameId: superBowlGameId, contestType: ContestType.SQUARES, templateId: preset.id },
    }), { status: 409, code: 'CONTEST_SQUARES_GAME_STARTED' });
    const otherPreset = expectDefined(expectDefined((await listContestConfigTemplates({ client: commissioner.client, query: { sportLeagueId } })).data).templates
      .find((template) => template.contestFormat !== ContestFormat.SQUARES), 'a setup of the league other than squares');
    expectFunctionalError(await createContest({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: { name: `Late ${otherPreset.templateKey} ${RUN}`, sportEventIds: [event.id], contestType: otherPreset.contestType, templateId: otherPreset.id },
    }), { status: 409, code: 'CONTEST_FIRST_GAME_STARTED' });
    const live = expectMatchesSchema(SquaresBoardResponseSchema, (await getSquaresBoard({ client: bob.client, path: { contestId } })).data);
    // The board names its game as the choice did, and says which of its scoring moments is the final one.
    expect([live.game.isNeutralSite, live.game.sideResults.map((side) => side.homeAway)]).toEqual([false, [HomeAway.AWAY, HomeAway.HOME]]);
    expect(live.scoringMoments).toEqual([1, 2, 3, 4].map((periodNumber) => ({ periodNumber, isFinal: periodNumber === 4 })));
    expect(live.contestStatus).toBe(ContestStatus.ACTIVE);
    // The grid's size is the API's, one row and one column for each last digit: the web draws it from this.
    expect(live.gridSize).toBe(10);
    expect(live.winners.map((winner) => [winner.periodNumber, winner.rowIndex, winner.columnIndex, winner.contestEntryId]))
      .toEqual([[1, 0, 3, aliceEntry], [2, 4, 0, bobEntry], [3, 5, 5, null]]);

    // A period past the game's own count is refused.
    expectFunctionalError(
      await saveGameSideLine({ throwOnError: false, client: a, path: { eventId: event.id, gameId: superBowlGameId, sideNumber: 1 }, body: { periodScores: [{ kind: 'REGULAR', periodNumber: 5, score: 1 }], note: SCOREBOARD_NOTE } }),
      { status: 422, code: 'MATCH_PERIOD_INVALID' },
    );
    // The feed states the final, the away team winning, with the quarters as the scoreboard had them.
    await playFinal([...quarters, final]);

    // --- Settled with its game, though the playoffs event is still under way -----------------------
    expect(expectDefined((await getContest({ client: alice.client, path: { contestId } })).data).contest.status).toBe(ContestStatus.COMPLETED);
    const settled = expectMatchesSchema(SquaresBoardResponseSchema, (await getSquaresBoard({ client: alice.client, path: { contestId } })).data);
    expect(settled.winners.map((winner) => [winner.periodNumber, winner.contestEntryId, winner.entryName !== null]))
      .toEqual([[1, aliceEntry, true], [2, bobEntry, true], [3, null, false], [4, aliceEntry, true]]);
    expect(settled.entries.map((entry) => [entry.contestEntryId, entry.boxCount, entry.displayPosition]))
      .toEqual([[aliceEntry, 10, '1'], [bobEntry, 9, '2']]);
  });

  it('lets Start and Create contest offer squares on a slot\'s free games, starting on the first of them, and refuses as createContest does once every game has the league\'s', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Squares Slot Director' });
    await promoteToRootAdmin(admin);
    const { eventId } = await titleGame(admin.client, Sport.FOOTBALL, { unit: PeriodUnit.QUARTER, count: 4 }, { games: 4 });
    const templateId = await copyOfSeededTemplate([eventId], 'nfl-squares');
    const { commissioner: { client }, league } = await buildLeagueWithCommissioner({ displayName: 'Squares Slot Commissioner', leagueName: `Squares Slot ${RUN}` });
    const starts = setUpStartsOf(expectDefined((await getCreateContestSetUp({ client, path: { id: league.id }, query: { sportEventId: eventId } })).data));
    const { startingSlotId } = expectDefined(starts.find((start) => start.templateId === templateId));
    const choices = async () => expectMatchesSchema(chosenGameChoicesSchema, (await getChosenGameChoices({ client, path: { id: league.id }, query: { sportEventId: eventId, templateId } })).data);
    const first = (await choices()).games;
    const gameIds = first.map(({ game }) => game.sportEventRoundMatchGameId);
    expect(gameIds).toHaveLength(4);
    const atSlot = async () => expectMatchesSchema(ContestOfferingAtSlotResponseSchema, (await getContestOfferingAtSlot({ client, path: { id: league.id }, query: { templateId, seasonSlotId: startingSlotId } })).data);
    const names = new Map(first.map(({ game, suggestedName }) => [game.sportEventRoundMatchGameId, suggestedName]));
    // No two games of the slot suggest one name (#4681).
    expect(new Set(names.values()).size).toBe(4);
    const create = (sportEventRoundMatchGameId: string) => createContest({
      throwOnError: false,
      client,
      path: { id: league.id },
      body: { name: expectDefined(names.get(sportEventRoundMatchGameId)), sportEventIds: [eventId], sportEventRoundMatchGameId, contestType: ContestType.SQUARES, templateId },
    });

    // Before each game's contest Start offers the setup, and Create contest starts on the first game
    // still free, which createContest takes; the one just used is listed apart, naming its contest.
    for (const gameId of gameIds) {
      expect((await atSlot()).setUpRefusal).toBeNull();
      const before = await choices();
      expect([before.defaultSportEventRoundMatchGameId, before.setUpRefusal]).toEqual([gameId, null]);
      const created = await create(gameId);
      expect(created.response?.status).toBe(201);
      expect(expectDefined(created.data).contest.name).toBe(names.get(gameId));
      const { games, usedGames } = await choices();
      const takenSoFar = gameIds.indexOf(gameId) + 1;
      expect(games.map(({ game }) => game.sportEventRoundMatchGameId)).toEqual(gameIds.slice(takenSoFar));
      expect(usedGames.map(({ game }) => game.sportEventRoundMatchGameId)).toEqual(gameIds.slice(0, takenSoFar));
      expect(expectDefined(usedGames.at(-1)).existingContestId).toBe(expectDefined(created.data).contest.id);
    }

    const full = await atSlot();
    expect(full.setUpRefusal).toBe(LeagueOfferRefusal.ALREADY_RUNNING);
    expect(full.existingContestId).not.toBeNull();
    // Every game listed as used is one createContest refuses, and no game is left to start on.
    const used = await choices();
    expect([used.defaultSportEventRoundMatchGameId, used.setUpRefusal]).toEqual([null, LeagueOfferRefusal.ALREADY_RUNNING]);
    expect(used.usedGames).toHaveLength(4);
    for (const { game } of used.usedGames) {
      const again = await create(game.sportEventRoundMatchGameId);
      expect([again.response?.status, again.error?.error.code]).toEqual([409, 'CONTEST_ALREADY_RUNNING']);
    }
  });
});

// A squares board follows its game's own periods: two halves or four quarters (#786), each read
// from the game's slot (#2047). One entry holds the top row, the other the left column, and every
// scoring moment lands in the top row.
describe('SDK Functional: squares on a title game, scored at the end of each of its periods', () => {
  it.each([
    [PeriodUnit.HALF, { unit: PeriodUnit.HALF, count: 2 }],
    [PeriodUnit.QUARTER, { unit: PeriodUnit.QUARTER, count: 4 }],
  ] as const)(
    'a game played in periods of a %s: a squares preset runs on it, takes a score for each period but the last, and settles a winner for every period',
    async (_unit, periods) => {
      const admin = await buildRegisteredUser({ displayName: 'College Squares Director' });
      await promoteToRootAdmin(admin);
      const a = admin.client;
      const { eventId, game: final, kickOff, playFinal } = await titleGame(a, Sport.BASKETBALL, periods, { games: 2, tierSize: 1 });
      expect([final.status, final.slot.periods]).toEqual(['SCHEDULED', periods]);

      const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'College Squares Commissioner', leagueName: `College Squares ${RUN} ${periods.unit}` });
      const member = await buildRegisteredUser({ displayName: 'College Squares Member' });
      const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
      await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });
      const templateId = await contestTemplateFor([eventId], ContestType.SQUARES);
      const contest = await createContest({
        throwOnError: false,
        client: commissioner.client,
        path: { id: league.id },
        body: {
          name: `College Squares ${RUN} ${periods.unit}`,
          sportEventIds: [eventId],
          sportEventRoundMatchGameId: await squaresGameIdOf(commissioner.client, { leagueId: league.id, sportEventId: eventId, templateId }, final),
          contestType: ContestType.SQUARES,
          templateId,
        },
      });
      expect([contest.error, contest.response?.status]).toEqual([undefined, 201]);
      const contestId = expectDefined(contest.data).contest.id;
      await openContest({ client: commissioner.client, path: { id: league.id, contestId } });

      // The commissioner's entry holds the top row, the member's the left column below it.
      const topRow = expectDefined((await enterContest({ client: commissioner.client, path: { contestId } })).data).entry.id;
      const leftColumn = expectDefined((await enterContest({ client: member.client, path: { contestId } })).data).entry.id;
      for (let index = 0; index < 10; index += 1) {
        await claimSquaresBox({ client: commissioner.client, path: { contestId, rowIndex: 0, columnIndex: index }, body: { contestEntryId: topRow } });
        if (index > 0) await claimSquaresBox({ client: member.client, path: { contestId, rowIndex: index, columnIndex: 0 }, body: { contestEntryId: leftColumn } });
      }
      const drawn = expectMatchesSchema(SquaresBoardResponseSchema, (await drawSquaresNumbers({ client: commissioner.client, path: { contestId } })).data);
      expect(drawn.periods).toEqual(periods);
      const digits = expectDefined(drawn.digits ?? undefined);
      const homeFor = (column: number) => expectDefined(digits.columnDigits[column]);
      const awayFor = (rowIndex: number) => expectDefined(digits.rowDigits[rowIndex]);

      // Every moment lands in the top row: the away score's last digit is row 0's, each period in a new column.
      const { count } = periods;
      expect((await setEventSlotsStatus(a, final.sportEventId, 'IN_PROGRESS')).response?.status).toBe(200);
      // The final tips off, as the feed states it: its lock passes, and the board goes live with its first period score (#3078).
      await kickOff();
      const finalGameId = expectDefined(final.games[0], 'the final\'s Game').id;
      const ends: { homeScore: number; awayScore: number }[] = [];
      for (let periodNumber = 1; periodNumber < count; periodNumber += 1) {
        ends.push({ homeScore: 10 * periodNumber + homeFor(periodNumber), awayScore: 10 * periodNumber + awayFor(0) });
        // On a fed game each line is the root admin's own entry, so it carries a note.
        for (const { sideNumber, body } of sideLinesOf(ends, SCOREBOARD_NOTE)) {
          expect((await saveGameSideLine({ throwOnError: false, client: a, path: { eventId: final.sportEventId, gameId: finalGameId, sideNumber }, body })).response?.status).toBe(200);
        }
      }
      // A period past the game's own count is refused.
      expectFunctionalError(
        await saveGameSideLine({ throwOnError: false, client: a, path: { eventId: final.sportEventId, gameId: finalGameId, sideNumber: 1 }, body: { periodScores: [{ kind: 'REGULAR', periodNumber: count + 1, score: 1 }], note: SCOREBOARD_NOTE } }),
        { status: 422, code: 'MATCH_PERIOD_INVALID' },
      );
      // The feed states the final, the home team winning, with the periods as the scoreboard had them.
      await playFinal([...ends, { homeScore: 100 + homeFor(0), awayScore: 90 + awayFor(0) }]);

      expect(expectDefined((await getContest({ client: member.client, path: { contestId } })).data).contest.status).toBe(ContestStatus.COMPLETED);
      const settled = expectMatchesSchema(SquaresBoardResponseSchema, (await getSquaresBoard({ client: member.client, path: { contestId } })).data);
      expect(settled.winners.map((winner) => [winner.periodNumber, winner.rowIndex, winner.contestEntryId]))
        .toEqual(Array.from({ length: count }, (_, index) => [index + 1, 0, topRow]));
      expect(settled.entries.map((entry) => [entry.contestEntryId, entry.displayPosition])).toEqual([[topRow, '1'], [leftColumn, '2']]);
    },
    120_000,
  );
});
