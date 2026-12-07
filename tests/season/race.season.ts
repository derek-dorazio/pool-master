/**
 * A synced race season's roster contests (test code): Formula 1 from the fake vendor, a league of
 * members, a tiered, a budget and a random-draw contest from the league's setups on one weekend,
 * rosters picked, the race run through the sync and the contests settled. See `season.season.ts`
 * for what the suite proves and `README.md` for how a run is built.
 */
import { getContest, listContestResults, runContestDraw } from '@poolmaster/shared/generated/hey-api';
import type { Client } from '@poolmaster/shared/generated/hey-api/client';
import { must, sleep } from './harness';
import { addSyncedSeason, championshipYearOfItsOwn, contestFromSetup, enter, leagueWithMembers, openFindings, pickRoster, syncAndRelease, syncScores, type Member } from './journey';
import { SeasonRun } from './run';
import { runAutoReleaseSweep } from './sweeps';
import { F1World } from './world/f1-world';

const KICKOFF_LEAD_MS = 3 * 60 * 1000;

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

async function entrySlotOf(client: Client, contestId: string): Promise<string> {
  const [slot] = (await must(getContest({ client, path: { contestId } }), 'Read the contest')).contest.coveredSlots;
  return slot.entrySlotId;
}

test('a synced race weekend\'s roster contests are set up, picked, raced and settled through the API', async () => {
  const world = new F1World(10);
  run = await SeasonRun.start(['f1'], () => world.routes());
  const year = await championshipYearOfItsOwn(run.admin);
  const league = await addSyncedSeason(run, 'f1', 'f1', year);
  world.rank(year - 1, world.drivers);
  world.rank(year, world.drivers);
  const [slot] = league.slots;
  const weekend = world.schedule(year, slot.name ?? slot.key, new Date(Date.now() + KICKOFF_LEAD_MS));

  const events = await syncAndRelease(run, league, runAutoReleaseSweep);
  expect(await openFindings(run.admin)).toEqual([]);
  const event = events.find((each) => each.status !== 'DRAFT');
  if (!event) throw new Error(`The weekend was not released: ${JSON.stringify(events.map((each) => [each.name, each.status]))}`);

  const { leagueId, commissioner, members } = await leagueWithMembers(run, 'Season Suite Racing', ['alex', 'blake']);
  // A tiered and a budget roster: Alex takes the best of the field's order, Blake the worst.
  const picked = [];
  for (const templateKey of ['formula-1-tiered-points', 'formula-1-budget-points']) {
    const contest = await contestFromSetup(commissioner, leagueId, league.id, templateKey, [event.id], `Season Suite ${templateKey}`);
    const entrySlotId = await entrySlotOf(commissioner, contest.id);
    for (const [member, lean] of [[members[0], 'BEST'], [members[1], 'WORST']] as const) await pickRoster(member, contest.id, await enter(member, contest.id), entrySlotId, lean);
    picked.push(contest);
  }
  // A random draw: both enter, and the commissioner's draw deals their rosters.
  const drawn = await contestFromSetup(commissioner, leagueId, league.id, 'formula-1-random-draw-points', [event.id], 'Season Suite random draw');
  for (const member of members) await enter(member, drawn.id);
  await must(runContestDraw({ client: commissioner, path: { contestId: drawn.id } }), 'Run the draw');

  await sleep(Math.max(0, new Date(weekend.end).getTime() + 5_000 - Date.now()));
  // The drivers finish in the field's order: the standings' order.
  world.finish(weekend, world.drivers);
  await syncScores(run, [event.id]);
  const results = (await must(listContestResults({ client: members[0].client, path: { id: leagueId }, query: { year } }), 'List the year\'s results')).contests;
  const winners = (contestId: string, all: readonly Member[]) => results.find((each) => each.contestId === contestId)?.winners.map((winner) => all.find((member) => member.squadId === winner.squadId)?.key);
  for (const contest of picked) expect(winners(contest.id, members)).toEqual(['alex']);
  const drawWinners = winners(drawn.id, members) ?? [];
  expect(drawWinners.length).toBeGreaterThan(0);
  for (const winner of drawWinners) expect(['alex', 'blake']).toContain(winner);
  expect(await openFindings(run.admin)).toEqual([]);
  expect(run.vendor.unscripted).toEqual([]);
  expect(run.vendor.violations).toEqual([]);
  expect(run.vendor.failures).toEqual([]);
});
