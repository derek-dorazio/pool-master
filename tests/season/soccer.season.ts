/**
 * A synced soccer league's weekly contests (test code): the Premier League from the fake vendor, a
 * match in every matchweek, a pick'em on one matchweek and a survivor over the last three, the
 * matches played through the sync and the contests settled. See `season.season.ts` for what the
 * suite proves and `README.md` for how a run is built.
 */
import { listContestResults } from '@poolmaster/shared/generated/hey-api';
import { must, sleep } from './harness';
import { addSyncedSeason, championshipYearOfItsOwn, contestFromSetup, coveredSlots, enter, leagueWithMembers, openFindings, pickSlot, seasonSlots, syncAndRelease, syncScores, type Member } from './journey';
import { SeasonRun } from './run';
import { runAutoReleaseSweep } from './sweeps';
import { SoccerWorld } from './world/soccer-world';

const KICKOFF_LEAD_MS = 3 * 60 * 1000;
/** The world has no season before this one, so no team has a rating to order a field by. */
const EXPECTED_WARNINGS = ['FIELD_HAS_NO_ORDER WARNING'];

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

/**
 * The run's open findings, as kind and severity: the one expected warning only on this league's own
 * events, any other finding as it is.
 */
async function findingsOf(admin: SeasonRun['admin'], eventIds: ReadonlySet<string>) {
  return (await openFindings(admin)).map((finding) => {
    const kind = `${finding.kind} ${finding.severity}`;
    return EXPECTED_WARNINGS.includes(kind) && eventIds.has(finding.sportEvent?.id ?? '') ? kind : { kind, syncKind: finding.syncKind, value: finding.providerValue, event: finding.sportEvent?.id };
  });
}

test('a synced soccer season\'s matchweek pick\'em and survivor are set up, picked, played and settled through the API', async () => {
  const world = new SoccerWorld('/epl/v2', 'match_ids', 4);
  run = await SeasonRun.start(['epl'], () => world.routes());
  const year = await championshipYearOfItsOwn(run.admin);
  const league = await addSyncedSeason(run, 'epl', 'epl', year);

  // A match in every matchweek, all kicking off together soon, a second apart.
  const firstKickoff = Date.now() + KICKOFF_LEAD_MS;
  league.slots.forEach((slot, index) => {
    const round = slot.place?.place;
    if (round === null || round === undefined) throw new Error(`The Premier League's slot ${slot.key} has no feed place`);
    world.schedule(year, round, world.teams[index % 4], world.teams[(index + 1) % 4], new Date(firstKickoff + index * 1000));
  });

  const events = await syncAndRelease(run, league, runAutoReleaseSweep);
  const eventIds = new Set(events.map((event) => event.id));
  // The warning is raised on this league's events, and nothing else is.
  const raised = await findingsOf(run.admin, eventIds);
  expect(raised.length).toBeGreaterThan(0);
  expect(raised.filter((each) => each !== EXPECTED_WARNINGS[0])).toEqual([]);
  const released = events.filter((event) => event.status !== 'DRAFT');
  const slots = await seasonSlots(run.admin, league);
  const eventOfSlot = (key: string) => {
    const event = released.find((each) => each.id === slots.find((slot) => slot.key === key)?.sportEventId);
    if (!event) throw new Error(`Slot ${key} has no released event (${JSON.stringify(events.map((each) => [each.name, each.status]))})`);
    return event.id;
  };
  const weekKeys = league.slots.map((slot) => slot.key);

  const { leagueId, commissioner, members } = await leagueWithMembers(run, 'Season Suite Soccer', ['alex', 'blake', 'casey']);
  const [alex, blake, casey] = members;

  // A pick'em on one matchweek: Alex backs the home side, Blake the away side.
  const pickEm = await contestFromSetup(commissioner, leagueId, league.id, 'premier-league-pick-em-straight-up', [eventOfSlot(weekKeys[2])], 'Season Suite Pick\'em');
  const [pickEmSlot] = await coveredSlots(alex.client, pickEm.id);
  for (const [member, backing] of [[alex, 'HOME'], [blake, 'AWAY']] as const) await pickSlot(member, pickEm.id, await enter(member, pickEm.id), pickEmSlot.contestSeasonSlotId, backing, true);

  // A survivor over the last three matchweeks: Alex backs a home side each week, Blake an away
  // side, and Casey a home side but makes no pick in the middle week.
  const survivorWeeks = weekKeys.slice(-3);
  const survivor = await contestFromSetup(commissioner, leagueId, league.id, 'premier-league-survivor', survivorWeeks.map(eventOfSlot), 'Season Suite Survivor');
  const survivorSlots = await coveredSlots(alex.client, survivor.id);
  for (const [member, backing, skip] of [[alex, 'HOME', undefined], [blake, 'AWAY', undefined], [casey, 'HOME', survivorWeeks[1]]] as const) {
    const entryId = await enter(member, survivor.id);
    for (const slot of survivorSlots.filter((each) => each.key !== skip)) await pickSlot(member, survivor.id, entryId, slot.contestSeasonSlotId, backing, true);
  }

  // Every match kicks off, then the home side wins every one; the sync reads it.
  await sleep(Math.max(0, firstKickoff + league.slots.length * 1000 + 5_000 - Date.now()));
  for (const match of world.matches) world.finish(match, 2, 1);
  await syncScores(run, released.map((event) => event.id));

  expect(run.vendor.unscripted).toEqual([]);
  expect(run.vendor.violations).toEqual([]);
  expect(run.vendor.failures).toEqual([]);
  expect((await findingsOf(run.admin, eventIds)).filter((each) => each !== EXPECTED_WARNINGS[0])).toEqual([]);
  const results = (await must(listContestResults({ client: alex.client, path: { id: leagueId }, query: { year } }), 'List the year\'s results')).contests;
  const winners = (contestId: string) => results.find((each) => each.contestId === contestId)?.winners.map((winner) => members.find((member: Member) => member.squadId === winner.squadId)?.key);
  expect(winners(pickEm.id)).toEqual(['alex']);
  expect(winners(survivor.id)).toEqual(['alex']);
});
