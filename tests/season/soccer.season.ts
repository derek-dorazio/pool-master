/**
 * A synced soccer league's weekly contests (test code): each league read by matchweek through the
 * one shared reader, the Premier League and MLS (#3857), from the fake vendor, a match in each of
 * the first three matchweeks and the last three, a pick'em on the third and a survivor over the
 * last three, the matches played through the sync and the contests settled. MLS's feed also lists
 * a match in no round, as a playoff match can be, which the sync raises as unplaced and never puts in a matchweek. The
 * survivors' middle matchweek's match is drawn, so every entry still in goes out on it: a survivor
 * pick needs its team to win. Each survivor ends once one entry or none is left, before its last
 * matchweek. See `season.season.ts` for what the suite proves and `README.md` for how a run is
 * built.
 */
import { survivorStandingOf } from '../support/opened-weekly-boards';
import { getSurvivorLeaderboard } from '@poolmaster/contract/sdk';
import { must } from './harness';
import { weekPlaceOf } from '../functional/survivor-week-place';
import { addSyncedSeason, asksAboutSchedule, awaitOpenFinding, championshipYearOfItsOwn, contestFromSetup, coveredSlots, enter, keysLeaning, kickOffNow, openFindings, pickSlot, SCHEDULE_AHEAD_MS, seasonCast, seasonSlots, settledWinners, syncAndRelease, syncScores, type Backing, type Lean } from './journey';
import { SeasonRun } from './run';
import { runAutoReleaseSweep } from './sweeps';
import { SoccerWorld } from './world/soccer-world';

/** The world has no season before this one, so no team has a rating to order a field by. */
const EXPECTED_WARNINGS = ['FIELD_HAS_NO_ORDER WARNING'];

let run: SeasonRun | undefined;

afterEach(async () => {
  await run?.stop();
  run = undefined;
});

/** Each league read by matchweek: its URL segment and provider league code, its vendor path and the keys of its week setups. */
const LEAGUES = [
  { name: 'the Premier League', code: 'epl', prefix: '/epl/v2', pickEm: 'premier-league-pick-em-straight-up', survivor: 'premier-league-survivor', listsUnnumbered: false },
  { name: 'MLS', code: 'mls', prefix: '/mls/v1', pickEm: 'mls-pick-em-straight-up', survivor: 'mls-survivor', listsUnnumbered: true },
] as const;

/**
 * Open findings, as kind and severity: the one expected warning only on this league's own
 * events, any other finding as it is.
 */
function asKinds(findings: Awaited<ReturnType<typeof openFindings>>, eventIds: ReadonlySet<string>) {
  return findings.map((finding) => {
    const kind = `${finding.kind} ${finding.severity}`;
    return EXPECTED_WARNINGS.includes(kind) && eventIds.has(finding.sportEvent?.id ?? '') ? kind : { kind, syncKind: finding.syncKind, value: finding.providerValue, event: finding.sportEvent?.id };
  });
}

test.each(LEAGUES)('$name: a synced soccer season\'s matchweek pick\'em and survivor are set up in two leagues, picked, played and settled through the API, a drawn match putting out every survivor entry that picked it', async ({ code, prefix, pickEm: pickEmKey, survivor: survivorKey, listsUnnumbered }) => {
  const world = new SoccerWorld(prefix, 'match_ids', 4);
  run = await SeasonRun.start([code], () => world.routes());
  const year = await championshipYearOfItsOwn(run.admin);
  const league = await addSyncedSeason(run, code, code, year);

  // A match in each of the first three matchweeks and the last three, all kicking off together
  // later, a second apart: the weeks between play the same way, and each event costs the run time.
  const firstKickoff = Date.now() + SCHEDULE_AHEAD_MS;
  const playedWeeks = [...league.slots.slice(0, 3), ...league.slots.slice(-3)];
  playedWeeks.forEach((slot, index) => {
    const round = slot.place?.place;
    if (round === null || round === undefined) throw new Error(`${code}'s slot ${slot.key} has no feed place`);
    world.schedule(year, round, world.teams[index % 4], world.teams[(index + 1) % 4], new Date(firstKickoff + index * 1000));
  });
  // A match the feed numbers in no round, a minute after the last matchweek's: no matchweek takes it.
  const unnumbered = listsUnnumbered ? world.schedule(year, null, world.teams[0], world.teams[2], new Date(firstKickoff + playedWeeks.length * 1000 + 60_000)) : undefined;

  const events = await syncAndRelease(run, league, runAutoReleaseSweep);
  const eventIds = new Set(events.map((event) => event.id));
  // The warning is raised on this league's events, and nothing else is.
  const raised = asKinds(await openFindings(run.admin), eventIds);
  expect(raised.length).toBeGreaterThan(0);
  // The match in no round is raised as one of the Season's unplaced games, and is in no matchweek's event.
  expect(raised.filter((each) => each !== EXPECTED_WARNINGS[0])).toEqual(unnumbered === undefined ? [] : [expect.objectContaining({ kind: 'GAMES_UNPLACED INFO' })]);
  const released = events.filter((event) => event.status !== 'DRAFT');
  const slots = await seasonSlots(run.admin, league);
  const eventOfSlot = (key: string) => {
    const event = released.find((each) => each.id === slots.find((slot) => slot.key === key)?.sportEventId);
    if (!event) throw new Error(`Slot ${key} has no released event (${JSON.stringify(events.map((each) => [each.name, each.status]))})`);
    return event.id;
  };
  const weekKeys = playedWeeks.map((slot) => slot.key);

  const cast = await seasonCast(run, 'Season Suite Soccer');
  const backingOf = (lean: Lean): Backing => (lean === 'BEST' ? 'HOME' : 'AWAY');
  const survivorWeeks = weekKeys.slice(-3);
  const plays = [];
  for (const castLeague of cast) {
    const { commissioner: { client: commissioner }, leagueId, leans } = castLeague;
    // A pick'em on one matchweek: a BEST member backs the home side, a WORST member the away side.
    const pickEm = await contestFromSetup(commissioner, leagueId, league.id, pickEmKey, [eventOfSlot(weekKeys[2])], `${castLeague.name} Pick'em`);
    const [pickEmSlot] = await coveredSlots(commissioner, pickEm.id);
    for (const [member, lean] of leans) await pickSlot(member, pickEm.id, await enter(member, pickEm.id), pickEmSlot.contestSeasonSlotId, backingOf(lean), true);

    // A survivor over the last three matchweeks, picked the same way; in North the commissioner
    // makes no pick in the middle week.
    const survivor = await contestFromSetup(commissioner, leagueId, league.id, survivorKey, survivorWeeks.map(eventOfSlot), `${castLeague.name} Survivor`);
    const survivorSlots = await coveredSlots(commissioner, survivor.id);
    const skipper = castLeague === cast[0] ? castLeague.commissioner : undefined;
    for (const [member, lean] of leans) {
      const entryId = await enter(member, survivor.id);
      for (const slot of survivorSlots.filter((each) => member !== skipper || each.key !== survivorWeeks[1])) await pickSlot(member, survivor.id, entryId, slot.contestSeasonSlotId, backingOf(lean), true);
    }
    plays.push({ castLeague, pickEm, survivor, skipper });
  }

  // The vendor brings every match forward to kick off now, then the home side wins every one but
  // the survivors' middle matchweek's, which is drawn; the sync reads it.
  const weekMatches = world.matches.filter((match) => match !== unnumbered);
  await kickOffNow(run, league, released.map((event) => event.id), (to) => world.bringForward(weekMatches, to));
  const drawn = weekMatches.at(-2);
  for (const match of weekMatches) {
    if (match === drawn) world.finish(match, 1, 1);
    else world.finish(match, 2, 1);
  }
  await syncScores(run, released.map((event) => event.id));
  // Every matchweek with a match has now kicked off and the feed never states the schedule complete, so the
  // findings check's next run asks the root admin whether it is (#2644, #3723). The row waits until that
  // finding is open (#3778), so it reads its findings after that run every time.
  await awaitOpenFinding(run.admin, asksAboutSchedule(league.seasonId), 'asking whether the Season\'s schedule is complete');

  expect(run.vendor.unscripted).toEqual([]);
  expect(run.vendor.violations).toEqual([]);
  expect(run.vendor.failures).toEqual([]);
  const findings = await openFindings(run.admin);
  expect(findings.filter(asksAboutSchedule(league.seasonId))).toHaveLength(1);
  expect(asKinds(findings.filter((finding) => !asksAboutSchedule(league.seasonId)(finding)), eventIds).filter((each) => each !== EXPECTED_WARNINGS[0])).toEqual(unnumbered === undefined ? [] : [expect.objectContaining({ kind: 'GAMES_UNPLACED INFO' })]);
  for (const { castLeague, pickEm, survivor, skipper } of plays) {
    const winners = await settledWinners(castLeague, year, [pickEm.id, survivor.id], 60_000);
    expect(winners(pickEm.id)).toEqual(keysLeaning(castLeague, 'BEST'));
    expect(winners(survivor.id)).toEqual(keysLeaning(castLeague, 'BEST'));
    // An away side's backers lose the first week. In North the skipper then misses the second and the
    // other home side's backer draws it, which puts both out, so the contest ends with nobody left and
    // the two share the win (#4625). In South one entry is left after the first week, which ends it
    // there, before the draw.
    const board = await must(getSurvivorLeaderboard({ client: castLeague.commissioner.client, path: { contestId: survivor.id } }), 'Read the survivor board');
    const keyOf = (squadId: string) => castLeague.members.find((member) => member.squadId === squadId)?.key ?? squadId;
    const endOf = (key: string) => (!keysLeaning(castLeague, 'BEST').includes(key) ? [false, 1, '0'] : skipper === undefined ? [true, null, '1'] : [false, 2, '1']);
    const byKey = (rows: ReadonlyArray<readonly [string, ...unknown[]]>) => [...rows].sort(([left], [right]) => left.localeCompare(right));
    expect(byKey(board.entries.map((entry) => [keyOf(entry.squad.id), survivorStandingOf(entry).alive, weekPlaceOf(board, survivorStandingOf(entry).eliminatedInSlotId), entry.totalText] as const)))
      .toEqual(byKey(board.entries.map((entry) => [keyOf(entry.squad.id), ...endOf(keyOf(entry.squad.id))] as const)));
  }
});
