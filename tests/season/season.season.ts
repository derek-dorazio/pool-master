/**
 * The full-season journey (test code): a new environment, a sport league synced from
 * the fake vendor in a championship year of its own, a league whose members are invited by email,
 * contests made from the league's setups, picks, results fed through the sync, settlement, a
 * correction and its re-settle, and the year's close with its year-in-review email. Every step goes
 * through the API but one: the Season's dates are moved around now (see `moveSeasonToNow`).
 *
 * The suite proves the wiring end to end; what each step decides in every case is the unit
 * suites' job (rules/testing-rules.md §2).
 */
import { getChampionship, getContest, listChampionshipYears, listContestResults, resettleEventSlot } from '@poolmaster/shared/generated/hey-api';
import type { Client } from '@poolmaster/shared/generated/hey-api/client';
import { awaitJobsIdle, awaitMail, must, sleep } from './harness';
import { addSyncedSeason, championshipYearOfItsOwn, contestFromSetup, enter, leagueWithMembers, openFindings, pickSlot, seasonSlots, syncAndRelease, syncScores, type Member } from './journey';
import { SeasonRun } from './run';
import { runAutoReleaseSweep, runChampionshipYearCheck } from './sweeps';
import { NflWorld, type NflGameRow } from './world/nfl-world';

/** Time from scheduling the games to the first kickoff: enough to sync, release, set up and pick. */
const KICKOFF_LEAD_MS = 3 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const EXPECTED_WARNINGS = ['BRACKET_SEATS_EMPTY WARNING', 'FIELD_HAS_NO_ORDER WARNING'];

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

async function coveredSlots(client: Client, contestId: string) {
  return (await must(getContest({ client, path: { contestId } }), 'Read the contest')).contest.coveredSlots;
}

async function results(client: Client, leagueId: string, year: number) {
  return (await must(listContestResults({ client, path: { id: leagueId }, query: { year } }), 'List the year\'s results')).contests;
}

function findingKinds(findings: Awaited<ReturnType<typeof openFindings>>): string[] {
  return [...new Set(findings.map((finding) => `${finding.kind} ${finding.severity}`))].sort();
}

/** Prints what a failing findings check needs to be read: each finding's source and what the vendor was not scripted for. */
function explainUnexpected(findings: Awaited<ReturnType<typeof openFindings>>): void {
  if (findings.length === 0) return;
  console.error(JSON.stringify({
    findings: findings.map((finding) => ({ kind: finding.kind, syncKind: finding.syncKind, value: finding.providerValue, valueName: finding.providerValueName, event: finding.sportEvent?.id })),
    unscripted: run?.vendor.unscripted,
    violations: run?.vendor.violations,
    failures: run?.vendor.failures,
  }, null, 1));
}

function winnersOf(contests: Awaited<ReturnType<typeof results>>, contestId: string, members: readonly Member[]): string[] {
  const contest = contests.find((each) => each.contestId === contestId);
  if (!contest) throw new Error(`Contest ${contestId} is not final`);
  return contest.winners.map((winner) => members.find((member) => member.squadId === winner.squadId)?.key ?? winner.squadName).sort();
}

test('a synced season is set up, picked, scored, settled, corrected, re-settled and closed through the API', async () => {
  const world = new NflWorld(4);
  run = await SeasonRun.start(['nfl'], () => world.routes());
  const year = await championshipYearOfItsOwn(run.admin);
  const league = await addSyncedSeason(run, 'nfl', 'nfl', year);

  // The vendor's season: two games in every regular-season week and one in every postseason round,
  // all starting together soon, so every slot of the year is dated and played within the run.
  const firstKickoff = Date.now() + KICKOFF_LEAD_MS;
  const gamesBySlot = new Map<string, NflGameRow[]>();
  league.slots.forEach((slot, index) => {
    const feedPlace = slot.place;
    if (feedPlace === null) throw new Error(`The NFL's slot ${slot.key} has no feed place`);
    const at = (offset: number) => new Date(firstKickoff + index * 1000 + offset);
    const team = (shift: number) => world.teams[(index + shift) % world.teams.length];
    const place = { postseason: feedPlace.seasonType !== 'REGULAR_SEASON', week: feedPlace.place ?? Number.NaN };
    gamesBySlot.set(slot.key, feedPlace.seasonType === 'REGULAR_SEASON'
      ? [world.schedule(year, place, team(0), team(1), at(0)), world.schedule(year, place, team(2), team(3), at(500))]
      : [world.schedule(year, place, team(0), team(1), at(0))]);
  });

  const events = await syncAndRelease(run, league, runAutoReleaseSweep);
  // Two warnings are the world's, not defects: it has no season before this one, so no team has a
  // rating to order a field by; and nobody seats the postseason bracket, which this row does not play.
  const findings = await openFindings(run.admin);
  explainUnexpected(findings.filter((finding) => !EXPECTED_WARNINGS.includes(`${finding.kind} ${finding.severity}`)));
  expect(findingKinds(findings)).toEqual(EXPECTED_WARNINGS);
  const released = events.filter((event) => event.status !== 'DRAFT');
  const slots = await seasonSlots(run.admin, league);
  const eventOfSlot = (key: string) => {
    const slot = slots.find((each) => each.key === key);
    const event = released.find((each) => each.id === slot?.sportEventId);
    if (!event) throw new Error(`Slot ${key} has no released event (${JSON.stringify(events.map((each) => [each.name, each.status]))})`);
    return event.id;
  };
  const weekKeys = league.slots.filter((slot) => slot.place?.seasonType === 'REGULAR_SEASON').map((slot) => slot.key);
  const pickEmWeek = weekKeys[2];
  const survivorWeeks = weekKeys.slice(-3);

  const { leagueId, commissioner, members } = await leagueWithMembers(run, 'Season Suite League', ['alex', 'blake', 'casey']);
  const [alex, blake, casey] = members;

  // A pick'em on one week: Alex backs every home side, Blake every away side.
  const pickEm = await contestFromSetup(commissioner, leagueId, league.id, 'nfl-pick-em-straight-up', [eventOfSlot(pickEmWeek)], 'Season Suite Pick\'em');
  const [pickEmSlot] = await coveredSlots(alex.client, pickEm.id);
  for (const [member, backing] of [[alex, 'HOME'], [blake, 'AWAY']] as const) {
    const entryId = await enter(member, pickEm.id);
    await pickSlot(member, pickEm.id, entryId, pickEmSlot.contestSeasonSlotId, backing, true);
  }

  // A survivor over the last three weeks: Alex backs a home side each week, Blake an away side,
  // and Casey backs a home side but makes no pick in the middle week.
  const survivor = await contestFromSetup(commissioner, leagueId, league.id, 'nfl-survivor', survivorWeeks.map(eventOfSlot), 'Season Suite Survivor');
  const survivorSlots = await coveredSlots(alex.client, survivor.id);
  for (const [member, backing, skip] of [[alex, 'HOME', undefined], [blake, 'AWAY', undefined], [casey, 'HOME', survivorWeeks[1]]] as const) {
    const entryId = await enter(member, survivor.id);
    for (const slot of survivorSlots.filter((each) => each.key !== skip)) await pickSlot(member, survivor.id, entryId, slot.contestSeasonSlotId, backing, true);
  }

  // Every game kicks off, then the home side wins every one; the sync reads it.
  await sleep(Math.max(0, firstKickoff + league.slots.length * 1000 + 5_000 - Date.now()));
  for (const game of world.games) world.play(game, 'final', 24, 17);
  await syncScores(run, released.map((event) => event.id));

  let yearResults = await results(alex.client, leagueId, year);
  expect(winnersOf(yearResults, pickEm.id, members)).toEqual(['alex']);
  expect(winnersOf(yearResults, survivor.id, members)).toEqual(['alex']);
  const survivorFinish = async (member: Member) => (await must(listContestResults({ client: member.client, path: { id: leagueId }, query: { year, squadId: member.squadId } }), 'List the team\'s results'))
    .contests.find((each) => each.contestId === survivor.id)?.squadFinish?.place;
  expect([await survivorFinish(alex), await survivorFinish(casey), await survivorFinish(blake)]).toEqual([1, 2, 3]);

  // The vendor corrects the pick'em week's first game: the away side won it. The sync raises the
  // change, and the root admin re-settles the slot.
  const [corrected] = gamesBySlot.get(pickEmWeek) ?? [];
  world.play(corrected, 'final', 17, 24);
  await syncScores(run, [eventOfSlot(pickEmWeek)]);
  const raised = (await openFindings(run.admin)).filter((finding) => !EXPECTED_WARNINGS.includes(`${finding.kind} ${finding.severity}`));
  explainUnexpected(raised.filter((finding) => finding.kind !== 'RESULT_CHANGED_AFTER_SETTLEMENT'));
  expect(raised.map((finding) => finding.kind)).toEqual(['RESULT_CHANGED_AFTER_SETTLEMENT']);
  const since = new Date();
  await must(resettleEventSlot({ client: run.admin, path: { eventId: eventOfSlot(pickEmWeek), seasonSlotId: pickEmSlot.seasonSlotId } }), 'Re-settle the corrected week');
  await awaitJobsIdle(run.admin, since);
  yearResults = await results(alex.client, leagueId, year);
  expect(winnersOf(yearResults, pickEm.id, members)).toEqual(['alex', 'blake']);

  // Once every slot of the year is final and its correction window has passed, the daily check
  // closes the year: the league's standings are kept and each member gets their year in review.
  const closeAt = new Date(Date.now() + 6 * HOUR_MS);
  await run.whileStopped(() => runChampionshipYearCheck(closeAt));
  await awaitJobsIdle(run.admin, new Date(Date.now() - 60_000));
  const { years } = await must(listChampionshipYears({ client: alex.client, path: { id: leagueId } }), 'List the championship years');
  expect(years.find((each) => each.year === year)?.isOver).toBe(true);
  await must(getChampionship({ client: alex.client, path: { id: leagueId, year } }), 'Read the closed year');
  for (const member of members) {
    const review = await awaitMail(run.mail, member.email, (mail) => mail.subject.includes(String(year)) && mail.subject.includes('Season Suite League'));
    expect(review).toBeDefined();
  }

  expect(run.vendor.unscripted).toEqual([]);
  expect(run.vendor.violations).toEqual([]);
  expect(run.vendor.failures).toEqual([]);
});
