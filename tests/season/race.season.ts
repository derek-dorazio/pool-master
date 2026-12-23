/**
 * A synced race season's roster contests (test code): Formula 1 from the fake vendor, a league of
 * members, a tiered, a budget and a random-draw contest from the league's setups on one weekend,
 * rosters picked, the race run through the sync and the contests settled. See `season.season.ts`
 * for what the suite proves and `README.md` for how a run is built.
 */
import { runContestDraw } from '@poolmaster/contract/sdk';
import { must } from './harness';
import { addSyncedSeason, championshipYearOfItsOwn, contestFromSetup, enter, entrySlotOf, keysLeaning, kickOffNow, openFindings, pickRoster, SCHEDULE_AHEAD_MS, seasonCast, settledWinners, syncAndRelease, syncScores } from './journey';
import { SeasonRun } from './run';
import { runAutoReleaseSweep } from './sweeps';
import { F1World } from './world/f1-world';

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

test('a synced race weekend\'s roster contests are set up, picked, raced and settled through the API', async () => {
  const world = new F1World(10);
  run = await SeasonRun.start(['f1'], () => world.routes());
  const year = await championshipYearOfItsOwn(run.admin);
  const league = await addSyncedSeason(run, 'f1', 'f1', year);
  world.rank(year - 1, world.drivers);
  world.rank(year, world.drivers);
  const [slot] = league.slots;
  const weekend = world.schedule(year, slot.name ?? slot.key, new Date(Date.now() + SCHEDULE_AHEAD_MS));

  const events = await syncAndRelease(run, league, runAutoReleaseSweep);
  expect(await openFindings(run.admin)).toEqual([]);
  const event = events.find((each) => each.status !== 'DRAFT');
  if (!event) throw new Error(`The weekend was not released: ${JSON.stringify(events.map((each) => [each.name, each.status]))}`);

  const cast = await seasonCast(run, 'Season Suite Racing');
  const plays = [];
  for (const castLeague of cast) {
    const { commissioner: { client: commissioner }, leagueId, leans, members } = castLeague;
    // A tiered and a budget roster: a BEST member takes the best of the field's order, a WORST member the worst.
    const picked = [];
    for (const templateKey of ['formula-1-tiered-points', 'formula-1-budget-points']) {
      const contest = await contestFromSetup(commissioner, leagueId, league.id, templateKey, [event.id], `${castLeague.name} ${templateKey}`);
      const entrySlotId = await entrySlotOf(commissioner, contest.id);
      for (const [member, lean] of leans) await pickRoster(member, contest.id, await enter(member, contest.id), entrySlotId, lean);
      picked.push(contest);
    }
    // A random draw: every member enters, and the commissioner's draw deals their rosters.
    const drawn = await contestFromSetup(commissioner, leagueId, league.id, 'formula-1-random-draw-points', [event.id], `${castLeague.name} random draw`);
    for (const member of members) await enter(member, drawn.id);
    await must(runContestDraw({ client: commissioner, path: { contestId: drawn.id } }), 'Run the draw');
    plays.push({ castLeague, picked, drawn });
  }

  // The vendor brings the weekend forward to start now, and its sessions are run.
  await kickOffNow(run, league, [event.id], (to) => world.bringForward(weekend, to));
  // The drivers finish in the field's order: the standings' order.
  world.finish(weekend, world.drivers);
  await syncScores(run, [event.id]);
  for (const { castLeague, picked, drawn } of plays) {
    const winners = await settledWinners(castLeague, year, [...picked, drawn].map((contest) => contest.id), 60_000);
    for (const contest of picked) expect(winners(contest.id)).toEqual(keysLeaning(castLeague, 'BEST'));
    const drawWinners = winners(drawn.id) ?? [];
    expect(drawWinners.length).toBeGreaterThan(0);
    for (const winner of drawWinners) expect(castLeague.members.map((member) => member.key)).toContain(winner);
  }
  // The row plays one weekend: the Season's other slots never get an event, so once the weekend
  // has finished the root admin is asked whether the Season's schedule is complete (#2644), on the
  // findings check's next run, which may or may not have come yet. It is not, and the row leaves it
  // open, as the postseason rows do.
  const askedAboutSchedule = (finding: { kind: string; sportLeagueSeason?: { id: string } | null }) => finding.kind === 'SEASON_SCHEDULE_NOT_COMPLETE' && finding.sportLeagueSeason?.id === league.seasonId;
  expect((await openFindings(run.admin)).filter((finding) => !askedAboutSchedule(finding))).toEqual([]);
  expect(run.vendor.unscripted).toEqual([]);
  expect(run.vendor.violations).toEqual([]);
  expect(run.vendor.failures).toEqual([]);
});
