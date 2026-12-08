/**
 * A synced postseason's contests (test code): the NFL from the fake vendor, its playoff seeds sent
 * by the standings and loaded onto the Season's seats, the playoff event released, and a bracket,
 * a playoff survivor and the team roster contests played round by round, as the vendor schedules
 * each round's games from the last round's winners. The better seed hosts and wins every game. See
 * `season.season.ts` for what the suite proves and `README.md` for how a run is built.
 */
import { claimSquaresBox, drawSquaresNumbers, getSeasonSlotBracketSeats, getSquaresBoard, listContestResults, listEventSquaresGames, loadSeasonSlotProviderSeeds, runContestDraw } from '@poolmaster/shared/generated/hey-api';
import { awaitJobsIdle, must, sleep } from './harness';
import { addSyncedSeason, championshipYearOfItsOwn, contestFromSetup, coveredSlots, enter, entrySlotOf, leagueWithMembers, openFindings, pickBySeed, pickRoster, seasonSlots, syncAndRelease, syncEvents, syncField, syncScores, type Member } from './journey';
import { SeasonRun } from './run';
import { runAutoReleaseSweep } from './sweeps';
import { NflWorld, type NflGameRow, type NflTeam } from './world/nfl-world';

/** Time from scheduling a round's games to their kickoff: enough to sync and pick. */
const FIRST_ROUND_LEAD_MS = 4 * 60 * 1000;
const NEXT_ROUND_LEAD_MS = 90 * 1000;

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

/** Each seat-holding slot's seeds loaded from the feed's standings, then the event's field synced so its bracket is built from them. */
async function loadSeeds(active: SeasonRun, slotIds: readonly string[], eventId: string): Promise<void> {
  for (const seasonSlotId of slotIds) {
    const { slot } = await must(getSeasonSlotBracketSeats({ client: active.admin, path: { seasonSlotId } }), 'Read the slot\'s seats');
    if (slot.seats.length > 0) await must(loadSeasonSlotProviderSeeds({ client: active.admin, path: { seasonSlotId } }), 'Load the slot\'s seeds');
  }
  await syncField(active, eventId);
}

test('a synced postseason\'s bracket, playoff survivor and team rosters are set up, picked round by round, played and settled through the API', async () => {
  const world = new NflWorld(16);
  const active = await SeasonRun.start(['nfl'], () => world.routes());
  run = active;
  const year = await championshipYearOfItsOwn(active.admin);
  const league = await addSyncedSeason(active, 'nfl', 'nfl', year);
  const postseason = league.slots.filter((slot) => slot.place?.seasonType === 'POSTSEASON');
  const weekOf = (index: number) => postseason[index].place?.place ?? Number.NaN;

  // Seeds 1 to 7 in each conference; the Wild Card round is 2 v 7, 3 v 6 and 4 v 5, the better seed at home.
  const conferences = [world.teams.filter((team) => team.conference === 'AFC'), world.teams.filter((team) => team.conference === 'NFC')];
  const seedOf = new Map<number, number>();
  for (const conference of conferences) conference.slice(0, 7).forEach((team, index) => { world.seed(year, team, index + 1); seedOf.set(team.id, index + 1); });
  const playRound = (games: readonly NflGameRow[]) => { for (const game of games) world.play(game, 'final', 27, 13); };
  const scheduleRound = (round: number, pairs: ReadonlyArray<readonly [NflTeam, NflTeam]>, at: Date) => pairs.map(([home, visitor]) => world.schedule(year, { postseason: true, week: weekOf(round) }, home, visitor, at));
  let kickoff = new Date(Date.now() + FIRST_ROUND_LEAD_MS);
  let round = scheduleRound(0, conferences.flatMap((conference) => [[conference[1], conference[6]], [conference[2], conference[5]], [conference[3], conference[4]]] as const), kickoff);

  await syncAndRelease(active, league, async () => undefined);
  const slots = await seasonSlots(active.admin, league);
  const playoffEventId = slots.find((slot) => slot.key === postseason[0].key)?.sportEventId;
  if (!playoffEventId) throw new Error('The postseason has no event');
  await loadSeeds(active, slots.filter((slot) => postseason.some((each) => each.key === slot.key)).map((slot) => slot.id), playoffEventId);
  const since = new Date();
  await active.whileStopped(runAutoReleaseSweep);
  await awaitJobsIdle(active.admin, since);
  expect(await openFindings(active.admin)).toEqual([]);

  const { leagueId, commissioner, members } = await leagueWithMembers(active, 'Season Suite Playoffs', ['alex', 'blake']);
  const [alex, blake] = members;
  const leans = [[alex, 'BEST'], [blake, 'WORST']] as const;

  // A bracket filled before the Wild Card round: Alex the better seed of every game, Blake the worse.
  const bracket = await contestFromSetup(commissioner, leagueId, league.id, 'nfl-bracket-straight-up', [playoffEventId], 'Season Suite Bracket');
  const [bracketSlot] = await coveredSlots(alex.client, bracket.id);
  for (const [member, lean] of leans) expect((await pickBySeed(member, bracket.id, await enter(member, bracket.id), bracketSlot.contestSeasonSlotId, lean)).status).toBe('SUBMITTED');

  // Team rosters: Alex the best seeds, Blake the worst; and a random draw both enter.
  const rosters = [];
  for (const templateKey of ['nfl-tiered-pick-3', 'nfl-budget-pick-3']) {
    const contest = await contestFromSetup(commissioner, leagueId, league.id, templateKey, [playoffEventId], `Season Suite ${templateKey}`);
    const entrySlotId = await entrySlotOf(commissioner, contest.id);
    for (const [member, lean] of leans) await pickRoster(member, contest.id, await enter(member, contest.id), entrySlotId, lean);
    rosters.push(contest);
  }
  const drawn = await contestFromSetup(commissioner, leagueId, league.id, 'nfl-random-draw-straight-up', [playoffEventId], 'Season Suite random draw');
  for (const member of members) await enter(member, drawn.id);
  await must(runContestDraw({ client: commissioner, path: { contestId: drawn.id } }), 'Run the draw');

  // Squares on the first Wild Card game: each member claims a row of ten boxes, then the
  // commissioner draws the digits, which closes claiming.
  const { defaultSportEventRoundMatchGameId: squaresGameId } = await must(listEventSquaresGames({ client: commissioner, path: { eventId: playoffEventId } }), 'List the squares games');
  if (squaresGameId === null) throw new Error('The playoffs offer no squares game');
  const squares = await contestFromSetup(commissioner, leagueId, league.id, 'nfl-squares', [playoffEventId], 'Season Suite Squares', squaresGameId);
  for (const [row, member] of members.entries()) {
    const contestEntryId = await enter(member, squares.id);
    for (let column = 0; column < 10; column += 1) {
      await must(claimSquaresBox({ client: member.client, path: { contestId: squares.id, rowIndex: row, columnIndex: column }, body: { contestEntryId } }), `${member.key} claims a box`);
    }
  }
  expect((await must(drawSquaresNumbers({ client: commissioner, path: { contestId: squares.id } }), 'Draw the squares digits')).digits).not.toBeNull();

  // A playoff survivor, picked a round at a time as each round's games are known.
  const survivor = await contestFromSetup(commissioner, leagueId, league.id, 'nfl-playoff-survivor', [playoffEventId], 'Season Suite Survivor');
  const survivorSlots = await coveredSlots(alex.client, survivor.id);
  const survivorEntries = new Map<Member, string>();
  for (const [member] of leans) survivorEntries.set(member, await enter(member, survivor.id));
  const pickSurvivorRound = async (index: number) => {
    for (const [member, lean] of leans) {
      const picking = pickBySeed(member, survivor.id, survivorEntries.get(member) ?? '', survivorSlots[index].contestSeasonSlotId, lean);
      // blake picks the worse seed, who loses, so blake goes out in the first round and picks no later one.
      if (index > 0 && member === blake) await expect(picking).rejects.toThrow('PREDICTION_ENTRY_ELIMINATED');
      else await picking;
    }
  };
  await pickSurvivorRound(0);

  // Each round: its games kick off, the better seed wins, the sync reads it, and the vendor
  // schedules the next round from the winners: the 1 seed hosts the worst seed left.
  const winnersOf = (games: readonly NflGameRow[]) => games.map((game) => game.home);
  let left = conferences.map((conference) => [conference[0]]);
  for (let index = 0; index < postseason.length; index += 1) {
    await sleep(Math.max(0, kickoff.getTime() + 5_000 - Date.now()));
    playRound(round);
    await syncScores(active, [playoffEventId]);
    if (index === postseason.length - 1) break;
    left = left.map((teams, conference) => [...teams, ...winnersOf(round).filter((team) => team.conference === conferences[conference][0].conference)].sort((a, b) => (seedOf.get(a.id) ?? 99) - (seedOf.get(b.id) ?? 99)));
    const pairs: Array<readonly [NflTeam, NflTeam]> = left.every((teams) => teams.length === 1)
      ? [[left[0][0], left[1][0]]]
      : left.flatMap((teams) => Array.from({ length: teams.length / 2 }, (_, pair) => [teams[pair], teams[teams.length - 1 - pair]] as const));
    left = left.map(() => []);
    kickoff = new Date(Date.now() + NEXT_ROUND_LEAD_MS);
    round = scheduleRound(index + 1, pairs, kickoff);
    // The events sync reads the new games, and the field sync places the reseeded round from them.
    await syncEvents(active, league);
    await syncField(active, playoffEventId);
    await pickSurvivorRound(index + 1);
  }

  expect(active.vendor.unscripted).toEqual([]);
  expect(active.vendor.violations).toEqual([]);
  expect(active.vendor.failures).toEqual([]);
  expect(await openFindings(active.admin)).toEqual([]);
  const results = (await must(listContestResults({ client: alex.client, path: { id: leagueId }, query: { year } }), 'List the year\'s results')).contests;
  const winners = (contestId: string) => results.find((each) => each.contestId === contestId)?.winners.map((winner) => members.find((member) => member.squadId === winner.squadId)?.key);
  const contests = [bracket, survivor, ...rosters];
  expect(contests.map((contest) => [contest.name, winners(contest.id)])).toEqual(contests.map((contest) => [contest.name, ['alex']]));
  const drawWinners = winners(drawn.id) ?? [];
  expect(drawWinners.length).toBeGreaterThan(0);
  for (const winner of drawWinners) expect(['alex', 'blake']).toContain(winner);

  // The squares grid settled on the game's quarter scores (the visitor down the side, 13 in
  // quarters of 3; the home team across the top, 27 in quarters of 6), each moment won by the box
  // at those last digits: the member holding it, or nobody when it is unclaimed.
  const board = await must(getSquaresBoard({ client: alex.client, path: { contestId: squares.id } }), 'Read the squares grid');
  expect(board.contestStatus).toBe('COMPLETED');
  expect(board.winners.map((moment) => [moment.periodNumber, moment.rowScore, moment.columnScore])).toEqual([[1, 3, 6], [2, 6, 12], [3, 9, 18], [4, 13, 27]]);
  const digits = board.digits;
  if (digits === null) throw new Error('The squares digits were never drawn');
  for (const moment of board.winners) {
    const row = digits.rowDigits.indexOf((moment.rowScore ?? Number.NaN) % 10);
    const column = digits.columnDigits.indexOf((moment.columnScore ?? Number.NaN) % 10);
    // Every digit is drawn once on each side, so a missing one is a broken draw, not an empty box.
    expect([row, column].every((index) => index >= 0)).toBe(true);
    const holder = board.boxes.find((box) => box.rowIndex === row && box.columnIndex === column);
    expect(moment.contestEntryId).toBe(holder?.contestEntryId ?? null);
  }
  expect(board.entries.reduce((sum, entry) => sum + entry.periodsWon, 0)).toBe(board.winners.filter((moment) => moment.contestEntryId !== null).length);
});
