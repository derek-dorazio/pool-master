/**
 * A synced golf tournament's roster contests (test code): the PGA TOUR from the fake vendor, a
 * league of members, a tiered, a budget and a random-draw contest from the league's setups on one
 * tournament, rosters picked, the tournament brought forward and played through the sync, and the
 * contests settled. The vendor dates a tournament by day only, so the run cannot schedule one a few
 * minutes ahead: it is scheduled for tomorrow, picked, then moved to today by the vendor, as a real
 * one brought forward would be. See `season.season.ts` for what the suite proves and `README.md`
 * for how a run is built.
 */
import { runContestDraw } from '@poolmaster/shared/generated/hey-api';
import { must, sleep } from './harness';
import { addSyncedSeason, championshipYearOfItsOwn, contestFromSetup, enter, entrySlotOf, keysLeaning, openFindings, pickRoster, seasonCast, settledWinners, syncAndRelease, syncEvents, syncScores } from './journey';
import { SeasonRun } from './run';
import { runAutoReleaseSweep } from './sweeps';
import { GolfWorld, vendorDay } from './world/golf-world';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Time the row needs from its start to the last pick, with room to spare (it takes about a minute). */
const PICKING_ROOM_MS = 20 * 60 * 1000;

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

test('a synced golf tournament\'s roster contests are set up, picked, played and settled through the API', async () => {
  // The tournament is set for tomorrow, so its picks close at the coming midnight UTC: a run that
  // starts too close to it waits until it has passed, so the tournament cannot start mid-picking.
  const untilMidnight = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() + 1) - Date.now();
  if (untilMidnight < PICKING_ROOM_MS) await sleep(untilMidnight + 60_000);
  const world = new GolfWorld(30);
  run = await SeasonRun.start(['pga'], () => world.routes());
  const year = await championshipYearOfItsOwn(run.admin);
  const league = await addSyncedSeason(run, 'pga', 'pga', year);
  const [slot] = league.slots;
  const tournament = world.schedule(year, slot.name ?? slot.key, vendorDay(new Date(Date.now() + DAY_MS)));

  const events = await syncAndRelease(run, league, runAutoReleaseSweep);
  expect(await openFindings(run.admin)).toEqual([]);
  const event = events.find((each) => each.status !== 'DRAFT');
  if (!event) throw new Error(`The tournament was not released: ${JSON.stringify(events.map((each) => [each.name, each.status]))}`);

  const cast = await seasonCast(run, 'Season Suite Golf');
  const plays = [];
  for (const castLeague of cast) {
    const { commissioner: { client: commissioner }, leagueId, leans, members } = castLeague;
    // A tiered and a budget roster: a BEST member takes the best of the field's order, a WORST member the worst.
    const picked = [];
    for (const templateKey of ['golf-tiered-pick-6-all-count', 'golf-budget-pick-6-all-count']) {
      const contest = await contestFromSetup(commissioner, leagueId, league.id, templateKey, [event.id], `${castLeague.name} ${templateKey}`);
      const entrySlotId = await entrySlotOf(commissioner, contest.id);
      for (const [member, lean] of leans) await pickRoster(member, contest.id, await enter(member, contest.id), entrySlotId, lean);
      picked.push(contest);
    }
    // A random draw: every member enters, and the commissioner's draw deals their rosters.
    const drawn = await contestFromSetup(commissioner, leagueId, league.id, 'golf-random-draw-1', [event.id], `${castLeague.name} random draw`);
    for (const member of members) await enter(member, drawn.id);
    await must(runContestDraw({ client: commissioner, path: { contestId: drawn.id } }), 'Run the draw');
    plays.push({ castLeague, picked, drawn });
  }

  // The vendor brings the tournament forward to today and starts it; the golfers finish in the
  // field's order, the world ranking's.
  world.start(tournament, vendorDay(new Date()));
  await syncEvents(run, league);
  world.finish(tournament, world.golfers);
  await syncScores(run, [event.id]);
  // A vendor reply the world could not make, or one off the vendor's document, explains the rest.
  expect(run.vendor.unscripted).toEqual([]);
  expect(run.vendor.violations).toEqual([]);
  expect(run.vendor.failures).toEqual([]);
  for (const { castLeague, picked, drawn } of plays) {
    const winners = await settledWinners(castLeague, year, [...picked, drawn].map((contest) => contest.id), 60_000);
    for (const contest of picked) expect(winners(contest.id)).toEqual(keysLeaning(castLeague, 'BEST'));
    const drawWinners = winners(drawn.id) ?? [];
    expect(drawWinners.length).toBeGreaterThan(0);
    for (const winner of drawWinners) expect(castLeague.members.map((member) => member.key)).toContain(winner);
  }
  expect(await openFindings(run.admin)).toEqual([]);
});
