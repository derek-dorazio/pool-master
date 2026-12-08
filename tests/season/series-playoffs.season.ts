/**
 * A synced best-of-series postseason's contests (test code): the WNBA from the fake vendor, its
 * eight playoff seeds sent by the standings and loaded onto the Season's seats, the playoff event
 * released, and a bracket, a playoff survivor and a random draw played round by round, as the
 * vendor schedules each round's series from the last round's winners. The better seed hosts and
 * wins every game, so every series is a sweep. See `season.season.ts` for what the suite proves
 * and `README.md` for how a run is built.
 */
import { listContestResults, loadSeasonSlotProviderSeeds, runContestDraw } from '@poolmaster/shared/generated/hey-api';
import { awaitJobsIdle, must, sleep } from './harness';
import { addSyncedSeason, championshipYearOfItsOwn, contestFromSetup, coveredSlots, enter, leagueWithMembers, openFindings, pickBySeed, seasonSlots, syncAndRelease, syncEvents, syncField, syncScores, type Member } from './journey';
import { SeasonRun } from './run';
import { runAutoReleaseSweep } from './sweeps';
import { WnbaWorld, type WnbaGameRow, type WnbaTeam } from './world/wnba-world';

/** Time from scheduling a round's games to their tip-off: enough to sync and pick. */
const FIRST_ROUND_LEAD_MS = 2 * 60 * 1000;
const NEXT_ROUND_LEAD_MS = 75 * 1000;
/** Games a sweep takes in each round: best of three, of five, then of seven. */
const SWEEP_GAMES = [2, 3, 4] as const;
/** The opening night of each Season the reference data holds before the run's, as the vendor lists it. */
const REFERENCE_OPENERS = [[2025, '2025-05-16T23:00:00Z'], [2026, '2026-05-15T23:00:00Z']] as const;

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

test('a synced best-of-series postseason\'s bracket, playoff survivor and random draw are set up, picked round by round, played and settled through the API', async () => {
  const world = new WnbaWorld(12);
  // The reference data's last two Seasons each opened with a game the feed lists: the first-game
  // read dates their calendar weeks from it.
  for (const [season, opener] of REFERENCE_OPENERS) world.finish(world.schedule(season, false, world.teams[0], world.teams[1], new Date(opener)), 80, 70);
  const active = await SeasonRun.start(['wnba'], () => world.routes());
  run = active;
  const year = await championshipYearOfItsOwn(active.admin);
  const league = await addSyncedSeason(active, 'wnba', 'wnba', year);
  const postseason = league.slots.filter((slot) => slot.place?.seasonType === 'POSTSEASON');
  expect(postseason).toHaveLength(SWEEP_GAMES.length);

  // Eight seeds across the league; the first round is 1 v 8, 2 v 7, 3 v 6 and 4 v 5, the better seed at home.
  const seeded = world.teams.slice(0, 8);
  const seedOf = new Map<number, number>();
  seeded.forEach((team, index) => { world.seed(year, team, index + 1); seedOf.set(team.id, index + 1); });
  const bySeed = (teams: readonly WnbaTeam[]) => [...teams].sort((a, b) => (seedOf.get(a.id) ?? 99) - (seedOf.get(b.id) ?? 99));
  // Each series' games, one a second apart from tip-off: the better seed hosts every one.
  const scheduleRound = (round: number, pairs: ReadonlyArray<readonly [WnbaTeam, WnbaTeam]>, at: Date) =>
    pairs.flatMap(([home, visitor]) => Array.from({ length: SWEEP_GAMES[round] }, (_, game) => world.schedule(year, true, home, visitor, new Date(at.getTime() + game * 1000))));
  let tipOff = new Date(Date.now() + FIRST_ROUND_LEAD_MS);
  // In the bracket's order (1 v 8 beside 4 v 5, 2 v 7 beside 3 v 6), so neighbouring series' winners meet next.
  let round = scheduleRound(0, [[seeded[0], seeded[7]], [seeded[3], seeded[4]], [seeded[1], seeded[6]], [seeded[2], seeded[5]]], tipOff);

  // The vendor names no round, so a series is placed by the bracket match its two teams hold: the
  // first sync maps the teams, the first round's seeds are loaded from the standings onto its seats,
  // and the next sync places the games, which makes the playoffs' event.
  await syncAndRelease(active, league, async () => undefined);
  for (const slot of await seasonSlots(active.admin, league)) {
    if (!postseason.some((place) => place.key === slot.key) || slot.bracketSeatCount === 0) continue;
    await must(loadSeasonSlotProviderSeeds({ client: active.admin, path: { seasonSlotId: slot.id } }), 'Load the slot\'s seeds');
  }
  await syncEvents(active, league);
  const slots = await seasonSlots(active.admin, league);
  const playoffEventId = slots.find((slot) => slot.key === postseason[0].key)?.sportEventId;
  if (!playoffEventId) throw new Error(`The postseason has no event; open findings: ${JSON.stringify(await openFindings(active.admin))}`);
  await syncField(active, playoffEventId);
  const since = new Date();
  await active.whileStopped(runAutoReleaseSweep);
  await awaitJobsIdle(active.admin, since);
  expect(await openFindings(active.admin)).toEqual([]);

  const { leagueId, commissioner, members } = await leagueWithMembers(active, 'Season Suite Series', ['alex', 'blake']);
  const [alex, blake] = members;
  const leans = [[alex, 'BEST'], [blake, 'WORST']] as const;

  // A bracket filled before the first round: Alex the better seed of every series, Blake the worse.
  const bracket = await contestFromSetup(commissioner, leagueId, league.id, 'wnba-bracket-straight-up', [playoffEventId], 'Season Suite Bracket');
  const [bracketSlot] = await coveredSlots(alex.client, bracket.id);
  for (const [member, lean] of leans) expect((await pickBySeed(member, bracket.id, await enter(member, bracket.id), bracketSlot.contestSeasonSlotId, lean)).status).toBe('SUBMITTED');

  const drawn = await contestFromSetup(commissioner, leagueId, league.id, 'wnba-random-draw-straight-up', [playoffEventId], 'Season Suite random draw');
  for (const member of members) await enter(member, drawn.id);
  await must(runContestDraw({ client: commissioner, path: { contestId: drawn.id } }), 'Run the draw');

  // A playoff survivor, picked a round at a time as each round's series are known.
  const survivor = await contestFromSetup(commissioner, leagueId, league.id, 'wnba-playoff-survivor', [playoffEventId], 'Season Suite Survivor');
  const survivorSlots = await coveredSlots(alex.client, survivor.id);
  const survivorEntries = new Map<Member, string>();
  for (const [member] of leans) survivorEntries.set(member, await enter(member, survivor.id));
  const pickSurvivorRound = async (index: number) => {
    for (const [member, lean] of leans) {
      const picking = pickBySeed(member, survivor.id, survivorEntries.get(member) ?? '', survivorSlots[index].contestSeasonSlotId, lean);
      // blake picks the worse seed, who is swept, so blake goes out in the first round and picks no later one.
      if (index > 0 && member === blake) await expect(picking).rejects.toThrow('PREDICTION_ENTRY_ELIMINATED');
      else await picking;
    }
  };
  await pickSurvivorRound(0);

  // Each round: its series tip off, the better seed sweeps, the sync reads it, and the vendor
  // schedules the next round's series between the winners of the bracket's neighbouring series.
  const winnersOf = (games: readonly WnbaGameRow[]) => [...new Set(games.map((game) => game.home))];
  for (let index = 0; index < postseason.length; index += 1) {
    await sleep(Math.max(0, tipOff.getTime() + 5_000 - Date.now()));
    for (const game of round) world.finish(game, 88, 75);
    await syncScores(active, [playoffEventId]);
    if (index === postseason.length - 1) break;
    const winners = winnersOf(round);
    const pairs = Array.from({ length: winners.length / 2 }, (_, pair) => bySeed([winners[2 * pair], winners[2 * pair + 1]]) as [WnbaTeam, WnbaTeam]);
    tipOff = new Date(Date.now() + NEXT_ROUND_LEAD_MS);
    round = scheduleRound(index + 1, pairs, tipOff);
    // The events sync reads the new games, and the field sync places each series by the match its two teams hold.
    await syncEvents(active, league);
    await syncField(active, playoffEventId);
    await pickSurvivorRound(index + 1);
  }

  expect(active.vendor.unscripted).toEqual([]);
  expect(active.vendor.violations).toEqual([]);
  expect(active.vendor.failures).toEqual([]);
  expect(await openFindings(active.admin)).toEqual([]);
  const everyContest = [bracket, survivor, drawn];
  const resultsBy = Date.now() + 120_000;
  let results = (await must(listContestResults({ client: alex.client, path: { id: leagueId }, query: { year } }), 'List the year\'s results')).contests;
  while (!everyContest.every((contest) => results.some((each) => each.contestId === contest.id)) && Date.now() < resultsBy) {
    await sleep(5_000);
    results = (await must(listContestResults({ client: alex.client, path: { id: leagueId }, query: { year } }), 'List the year\'s results')).contests;
  }
  const winners = (contestId: string) => results.find((each) => each.contestId === contestId)?.winners.map((winner) => members.find((member) => member.squadId === winner.squadId)?.key);
  expect([bracket, survivor].map((contest) => [contest.name, winners(contest.id)])).toEqual([bracket, survivor].map((contest) => [contest.name, ['alex']]));
  const drawWinners = winners(drawn.id) ?? [];
  expect(drawWinners.length).toBeGreaterThan(0);
  for (const winner of drawWinners) expect(['alex', 'blake']).toContain(winner);
});
