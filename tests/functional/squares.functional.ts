import { readFileSync } from 'node:fs';
import { passMatchKickoff } from '../support/clock-passes';
import { join } from 'node:path';
import {
  acceptInvitation,
  claimSquaresBox,
  clearSquaresBox,
  createContest,
  drawSquaresNumbers,
  enterContest,
  generateInviteLink,
  getContest,
  getEventBracket,
  getSquaresBoard,
  listContestConfigTemplates,
  listEvents,
  listSportLeagues,
  getContestConfiguration,
  openContest,
  updateContestConfiguration,
  saveGameSideLine,
  recordEventMatchResult,
  listEventSquaresGames,
} from '@poolmaster/contract/sdk';
import { ContestFormat, ContestStatus, isAtPlace, matchPlaceOf, PeriodUnit, ContestType, Sport } from '@poolmaster/shared/domain';
import { SquaresBoardResponseSchema, SquaresGameChoicesResponseSchema } from '@poolmaster/shared/dto';
import { LoadMode } from '../../packages/core-api/scripts/seed-golf/load-report';
import { loadSportData } from '../../packages/core-api/scripts/seed-golf/seed-golf';
import { parseSportDataFile } from '../../packages/core-api/scripts/seed-golf/sport-data-file';
import { buildLeagueWithCommissioner, buildRegisteredUser, inCurrentSeason, promoteToRootAdmin, seasonEvents, setEventSlotsStatus } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { EVERY_GAME_PLAYED, oneEventOf, tagBoxScores, withoutTestDataRoster } from '../support/sport-test-seed';
import { sportRowKeys } from '../support/sport-rows';
import { resultBody, sideLinesOf, withHomeAwayRead } from '../support/match-requests';
import { squaresGameIdOf } from './squares-games';
import { deleteRunParticipants } from './season-seats';
import { MatchSide } from '../support/match-sides';

// Super Bowl squares end to end over HTTP (#711): the NFL playoffs test seed loads with its Super
// Bowl still to play. A commissioner runs a squares contest on it from the NFL's squares preset,
// two members claim boxes, the commissioner draws the numbers, an admin enters the quarter scores
// and the final, and the contest settles with the game: each quarter's box wins, and the entries
// are placed by the quarters they won.

const RUN = `squares-${Date.now()}`;
const SEED_FILE = join(__dirname, '../../packages/core-api/scripts/seed-golf/american-football-2026-nfl-playoffs-test.json');
/** The Super Bowl's place: round 4's match 1, as each round numbers its games from 1 (#2161). */
const SUPER_BOWL = { roundNumber: 4, matchNumber: 1 };

const created = { sportEventIds: new Set<string>() };

async function cleanup(): Promise<void> {
  const db = getFunctionalPrisma();
  const eventIds = [...created.sportEventIds];
  // The run's players, read before its fields go (the loader finds a player by name, #2040).
  const runParticipantIds = (await db.sportEventParticipant.findMany({ where: { sportEventId: { in: eventIds } }, select: { participantId: true } }))
    .map((row) => row.participantId);
  if (eventIds.length) {
    await db.contestSquaresGame.deleteMany({ where: { game: { sportEventId: { in: eventIds } } } });
    await db.sportEventRoundMatch.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventParticipantStanding.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventSlotParticipantValuation.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventParticipant.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventRound.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventSlotTier.deleteMany({ where: { slot: { sportEventId: { in: eventIds } } } });
    await db.sportEvent.deleteMany({ where: { id: { in: eventIds } } });
  }
  // Only those no other event's field still holds.
  await deleteRunParticipants(db, runParticipantIds, { unfieldedOnly: true });
}

afterAll(async () => {
  await cleanupFunctionalData();
  await cleanup();
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: Super Bowl squares', () => {
  it('runs a squares contest on the Super Bowl from claiming boxes to settled winners, each quarter\'s box winning', async () => {
    // The migration's reference row, restored in case an earlier suite cleared the sports table.
    await getFunctionalPrisma().sport.upsert({
      where: { sport: Sport.FOOTBALL },
      create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) },
      update: {},
    });
    const admin = await buildRegisteredUser({ displayName: 'Squares Director' });
    await promoteToRootAdmin(admin);
    const a = admin.client;

    // --- The test seed, its Super Bowl not yet played ---------------------------------------------
    const file = parseSportDataFile(JSON.parse(readFileSync(SEED_FILE, 'utf8')) as unknown);
    const tagged = (key: string | null) => (key === null ? null : `${RUN}-${key}`);
    const [playoffs] = file.sportLeagues[0].events;
    playoffs.name = `NFL Playoffs ${RUN}`;
    for (const player of file.sportLeagues[0].players) player.key = expectDefined(tagged(player.key));
    for (const entry of playoffs.field) entry.player = expectDefined(tagged(entry.player));
    for (const match of playoffs.matches ?? []) match.sides = match.sides.map((side) => ({ ...side, player: tagged(side.player) }));
    tagBoxScores(file.sportLeagues[0], (key) => expectDefined(tagged(key)));
    withoutTestDataRoster(file.sportLeagues[0]);
    const superBowlRow = expectDefined((playoffs.matches ?? []).find((match) => isAtPlace(match, SUPER_BOWL)));
    delete superBowlRow.result;
    delete superBowlRow.periodScores;
    // The loader makes the event in the NFL's current Season; another suite may have moved it.
    await inCurrentSeason((await getFunctionalPrisma().sportLeague.findFirstOrThrow({ where: { name: 'NFL', displayOrder: { not: null } }, select: { id: true } })).id, 2026);
    await loadSportData(file, { getClient: () => Promise.resolve(a), now: new Date(), mode: LoadMode.APPLY, resultsThrough: EVERY_GAME_PLAYED });

    const nfl = expectDefined(expectDefined((await listSportLeagues({ client: a, query: { sport: Sport.FOOTBALL } })).data).sportLeagues
      .find((league) => league.name === 'NFL'));
    const event = expectDefined((await seasonEvents(a, nfl.id, 2026))
      .find((row) => row.name === playoffs.name));
    created.sportEventIds.add(event.id);
    const superBowl = expectDefined(expectDefined((await getEventBracket({ client: a, path: { eventId: event.id } })).data).matches.map(withHomeAwayRead)
      .find((match) => isAtPlace(match, SUPER_BOWL)));
    expect([superBowl.status, superBowl.homeScore]).toEqual(['SCHEDULED', null]);

    // --- The league, and a squares contest from the NFL's squares preset ----------------------------
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Squares Commissioner', leagueName: `Squares ${RUN}` });
    const [alice, bob] = await Promise.all(['Squares Alice', 'Squares Bob'].map((displayName) => buildRegisteredUser({ displayName })));
    for (const member of [alice, bob]) {
      const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
      await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });
    }
    const [preset] = expectDefined((await listContestConfigTemplates({
      client: commissioner.client,
      query: { sportLeagueId: nfl.id },
    })).data).templates
      .filter((template) => template.contestFormat === ContestFormat.SQUARES);
    expect([preset.templateKey, preset.isDefault]).toEqual(['nfl-squares', true]);

    // The API lists the Games a squares contest can be played on, the Super Bowl's first and its default (#2050).
    const choices = expectMatchesSchema(SquaresGameChoicesResponseSchema, (await listEventSquaresGames({ client: commissioner.client, path: { eventId: event.id } })).data);
    const [firstChoice] = choices.games;
    expect([firstChoice.match.id, firstChoice.gameNumber]).toEqual([superBowl.id, 1]);
    expect(choices.defaultSportEventRoundMatchGameId).toBe(firstChoice.sportEventRoundMatchGameId);
    expect(choices.games.every((choice) => choice.match.status === 'SCHEDULED')).toBe(true);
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
    expect([claimed.claimsOpen, claimed.drawOpen, claimed.digits]).toEqual([true, true, null]);

    // --- The draw ------------------------------------------------------------------------------------
    expect((await drawSquaresNumbers({ throwOnError: false, client: alice.client, path: { contestId } })).response?.status).toBe(403);
    const drawn = expectMatchesSchema(SquaresBoardResponseSchema, (await drawSquaresNumbers({ client: commissioner.client, path: { contestId } })).data);
    const digits = expectDefined(drawn.digits ?? undefined);
    expect([...digits.rowDigits].sort((left, right) => left - right)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect([drawn.claimsOpen, drawn.drawOpen]).toEqual([false, false]);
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
    // The Super Bowl kicks off: its lock passes, which closes the board's cutoff (#3078).
    await passMatchKickoff(getFunctionalPrisma(), event.id, superBowl.id);
    // Each quarter goes in as both sides' lines through it, as a root admin keeps the scoreboard (#3284).
    for (let through = 1; through <= quarters.length; through += 1) {
      for (const { sideNumber, body } of sideLinesOf(quarters.slice(0, through))) {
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
    }), { status: 422, code: 'CONTEST_SQUARES_GAME_STARTED' });
    const otherPreset = expectDefined(expectDefined((await listContestConfigTemplates({ client: commissioner.client, query: { sportLeagueId: nfl.id } })).data).templates
      .find((template) => template.contestFormat !== ContestFormat.SQUARES), 'an NFL preset other than squares');
    expectFunctionalError(await createContest({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: { name: `Late ${otherPreset.templateKey} ${RUN}`, sportEventIds: [event.id], contestType: otherPreset.contestType, templateId: otherPreset.id },
    }), { status: 422, code: 'CONTEST_FIRST_GAME_STARTED' });
    const live = expectMatchesSchema(SquaresBoardResponseSchema, (await getSquaresBoard({ client: bob.client, path: { contestId } })).data);
    expect(live.contestStatus).toBe(ContestStatus.ACTIVE);
    // The grid's size is the API's, one row and one column for each last digit: the web draws it from this.
    expect(live.gridSize).toBe(10);
    expect(live.winners.map((winner) => [winner.periodNumber, winner.rowIndex, winner.columnIndex, winner.contestEntryId]))
      .toEqual([[1, 0, 3, aliceEntry], [2, 4, 0, bobEntry], [3, 5, 5, null]]);

    expect((await recordEventMatchResult({
      throwOnError: false,
      client: a,
      path: { eventId: event.id, ...SUPER_BOWL },
      body: resultBody({ winnerSide: MatchSide.AWAY, ...final }),
    })).response?.status).toBe(200);

    // --- Settled with its game, though the playoffs event is still under way -----------------------
    expect(expectDefined((await getContest({ client: alice.client, path: { contestId } })).data).contest.status).toBe(ContestStatus.COMPLETED);
    const settled = expectMatchesSchema(SquaresBoardResponseSchema, (await getSquaresBoard({ client: alice.client, path: { contestId } })).data);
    expect(settled.winners.map((winner) => [winner.periodNumber, winner.contestEntryId, winner.entryName !== null]))
      .toEqual([[1, aliceEntry, true], [2, bobEntry, true], [3, null, false], [4, aliceEntry, true]]);
    expect(settled.entries.map((entry) => [entry.contestEntryId, entry.boxCount, entry.displayPosition]))
      .toEqual([[aliceEntry, 10, '1'], [bobEntry, 9, '2']]);
  });
});

// Each league's squares preset on its own final: men's college basketball played in two halves,
// women's in quarters (#786), each read from the final's slot (#2047). Squares are only on football
// and March Madness (#2164). Each test seed loads with every game played but the final; one entry
// holds the top row, the other the left column, and every scoring moment lands in the top row.
const LEAGUE_FINALS = [
  { sport: Sport.BASKETBALL, file: 'basketball-2026-ncaa-tournaments-test.json', league: 'NCAA Men\'s Basketball', event: 'NCAA Men\'s Tournament', templateKey: 'ncaa-men-squares', periods: { unit: PeriodUnit.HALF, count: 2 } },
  { sport: Sport.BASKETBALL, file: 'basketball-2026-ncaa-tournaments-test.json', league: 'NCAA Women\'s Basketball', event: 'NCAA Women\'s Tournament', templateKey: 'ncaa-women-squares', periods: { unit: PeriodUnit.QUARTER, count: 4 } },
] as const;

describe('SDK Functional: squares on each league\'s final, scored at the end of each of its periods', () => {
  it.each(LEAGUE_FINALS.map((row) => [row.league, row.periods.unit, row] as const))(
    '%s, %s: the league\'s squares preset runs on its final, takes a score for each period but the last, and settles a winner for every period',
    async (_league, _unit, row) => {
      const admin = await buildRegisteredUser({ displayName: 'College Squares Director' });
      await promoteToRootAdmin(admin);
      const a = admin.client;
      const tag = `${RUN}-${row.templateKey}`;
      const file = oneEventOf(row.file, row.league, row.event)(tag, 2099);
      const [event] = file.sportLeagues[0].events;
      const matches = event.matches ?? [];
      // The final is the one game of the last round.
      const finalRow = expectDefined(matches.find((match) => match.roundNumber === Math.max(...matches.map((each) => each.roundNumber))));
      const finalPlace = matchPlaceOf(finalRow);
      delete finalRow.result;
      delete finalRow.periodScores;
      await loadSportData(file, { getClient: () => Promise.resolve(a), now: new Date(), mode: LoadMode.APPLY, resultsThrough: EVERY_GAME_PLAYED });

      const sportLeague = expectDefined(expectDefined((await listSportLeagues({ client: a, query: { sport: row.sport } })).data).sportLeagues
        .find((league) => league.name === row.league));
      const loaded = expectDefined(expectDefined((await listEvents({ client: a, query: { sportLeagueId: sportLeague.id } })).data).events
        .find((each) => each.name === event.name));
      created.sportEventIds.add(loaded.id);
      const final = expectDefined(expectDefined((await getEventBracket({ client: a, path: { eventId: loaded.id } })).data).matches.map(withHomeAwayRead)
        .find((match) => isAtPlace(match, finalPlace)));
      expect([final.status, final.slot.periods]).toEqual(['SCHEDULED', row.periods]);

      const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'College Squares Commissioner', leagueName: `College Squares ${tag}` });
      const member = await buildRegisteredUser({ displayName: 'College Squares Member' });
      const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
      await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });
      const preset = expectDefined(expectDefined((await listContestConfigTemplates({
        client: commissioner.client,
        query: { sportLeagueId: sportLeague.id },
      })).data).templates.find((template) => template.contestFormat === ContestFormat.SQUARES && template.sportLeagueId === sportLeague.id), `${row.league}'s squares preset`);
      expect([preset.templateKey, preset.isDefault]).toEqual([row.templateKey, true]);
      const contest = await createContest({
        throwOnError: false,
        client: commissioner.client,
        path: { id: league.id },
        body: {
          name: `College Squares ${tag}`,
          sportEventIds: [loaded.id],
          sportEventRoundMatchGameId: await squaresGameIdOf(commissioner.client, loaded.id, final.id),
          contestType: ContestType.SQUARES,
          templateId: preset.id,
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
      expect(drawn.periods).toEqual(row.periods);
      const digits = expectDefined(drawn.digits ?? undefined);
      const homeFor = (column: number) => expectDefined(digits.columnDigits[column]);
      const awayFor = (rowIndex: number) => expectDefined(digits.rowDigits[rowIndex]);

      // Every moment lands in the top row: the away score's last digit is row 0's, each period in a new column.
      const { count } = row.periods;
      expect((await setEventSlotsStatus(a, final.sportEventId, 'IN_PROGRESS')).response?.status).toBe(200);
      // The final tips off: its lock passes, and the board goes live with its first period score (#3078).
      await passMatchKickoff(getFunctionalPrisma(), final.sportEventId, final.id);
      const finalGameId = expectDefined(final.games[0], 'the final\'s Game').id;
      const ends: { homeScore: number; awayScore: number }[] = [];
      for (let periodNumber = 1; periodNumber < count; periodNumber += 1) {
        ends.push({ homeScore: 10 * periodNumber + homeFor(periodNumber), awayScore: 10 * periodNumber + awayFor(0) });
        for (const { sideNumber, body } of sideLinesOf(ends)) {
          expect((await saveGameSideLine({ throwOnError: false, client: a, path: { eventId: final.sportEventId, gameId: finalGameId, sideNumber }, body })).response?.status).toBe(200);
        }
      }
      // A period past the game's own count is refused.
      expectFunctionalError(
        await saveGameSideLine({ throwOnError: false, client: a, path: { eventId: final.sportEventId, gameId: finalGameId, sideNumber: 1 }, body: { periodScores: [{ kind: 'REGULAR', periodNumber: count + 1, score: 1 }], note: null } }),
        { status: 422, code: 'MATCH_PERIOD_INVALID' },
      );
      expect((await recordEventMatchResult({
        throwOnError: false,
        client: a,
        path: { eventId: final.sportEventId, ...finalPlace },
        body: resultBody({ winnerSide: MatchSide.HOME, homeScore: 100 + homeFor(0), awayScore: 90 + awayFor(0) }),
      })).response?.status).toBe(200);

      expect(expectDefined((await getContest({ client: member.client, path: { contestId } })).data).contest.status).toBe(ContestStatus.COMPLETED);
      const settled = expectMatchesSchema(SquaresBoardResponseSchema, (await getSquaresBoard({ client: member.client, path: { contestId } })).data);
      expect(settled.winners.map((winner) => [winner.periodNumber, winner.rowIndex, winner.contestEntryId]))
        .toEqual(Array.from({ length: count }, (_, index) => [index + 1, 0, topRow]));
      expect(settled.entries.map((entry) => [entry.contestEntryId, entry.displayPosition])).toEqual([[topRow, '1'], [leftColumn, '2']]);
    },
    120_000,
  );
});
