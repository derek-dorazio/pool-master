/**
 * A championship year across two sports (test code): the NFL's regular season and postseason and a
 * PGA TOUR tournament from the fake vendor, both in one championship year of the run's own, and
 * both of the cast's leagues playing a contest in each. The year waits while either sport has a
 * contest still to settle, however late the check runs; the golf league's season cup crowns on its
 * own once its tournament is final; and once both sports are final the year closes, its league
 * championship counting the contests of both sports, and every member gets their year in review.
 * See `season.season.ts` for what the suite proves and `README.md` for how a run is built.
 */
import { getChampionship, listCups, updateProviderLeague } from '@poolmaster/contract/sdk';
import { awaitJobsIdle, awaitMail, must, sleep } from './harness';
import { addSyncedSeason, championshipYearOfItsOwn, stateScheduleComplete, contestFromSetup, coveredSlots, enter, entrySlotOf, keysLeaning, kickOffNow, openFindings, pickRoster, pickSlot, SCHEDULE_AHEAD_MS, seasonCast, seasonSlots, settledWinners, syncAndRelease, syncEvents, syncScores, type CastLeague } from './journey';
import { SeasonRun } from './run';
import { runAutoReleaseSweep, runChampionshipYearCheck } from './sweeps';
import { GolfWorld, vendorDay } from './world/golf-world';
import { NflWorld } from './world/nfl-world';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Time the row needs from its start to the last golf pick, with room to spare. */
const PICKING_ROOM_MS = 20 * 60 * 1000;
/** The stat correction window the reference data gives golf: the feed's date-only end needs it (see `golf.season.ts`). */
const GOLF_STAT_CORRECTION_HOURS = 48;
/** A year check run this late is past every slot's end and correction window: the golf tournament ends today, and its 48-hour window closes two days later, so four days clears it with a day to spare. */
const YEAR_CHECK_AT_MS = 4 * DAY_MS;
/** The NFL's warnings that are the world's, not defects (see `season.season.ts`). */
const NFL_WARNINGS = ['BRACKET_SEATS_EMPTY', 'FIELD_HAS_NO_ORDER'];

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

test('a championship year with contests in two sports waits for both, crowns the golf season cup, then closes with one league championship counting both sports', async () => {
  // The golf tournament is set for tomorrow, so its picks close at the coming midnight UTC: a run
  // that starts too close to it waits until it has passed (see `golf.season.ts`).
  const untilMidnight = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() + 1) - Date.now();
  if (untilMidnight < PICKING_ROOM_MS) await sleep(untilMidnight + 60_000);
  const nfl = new NflWorld(4);
  const golf = new GolfWorld(12);
  const active = await SeasonRun.start(['nfl', 'pga'], () => ({ ...nfl.routes(), ...golf.routes() }));
  run = active;
  const pgaProviderLeague = active.providerLeagueIds.get('pga');
  if (pgaProviderLeague === undefined) throw new Error('The provider has no pga league');
  await must(updateProviderLeague({ client: active.admin, path: { providerId: active.providerId, providerLeagueId: pgaProviderLeague }, body: { statCorrectionHours: GOLF_STAT_CORRECTION_HOURS } }), 'Give golf its correction window back');
  const year = await championshipYearOfItsOwn(active.admin);
  const football = await addSyncedSeason(active, 'nfl', 'nfl', year);
  const pga = await addSyncedSeason(active, 'pga', 'pga', year);
  // The golf Season's schedule is its one tournament, stated complete by a root admin (#2644), so
  // its season cup can crown.
  await stateScheduleComplete(active, pga);

  // The NFL's season: one game in every slot, all kicking off together later, the home side
  // winning, so every NFL slot of the year is dated and played within the run.
  const firstKickoff = Date.now() + SCHEDULE_AHEAD_MS;
  football.slots.forEach((slot, index) => {
    const feedPlace = slot.place;
    if (feedPlace === null) throw new Error(`The NFL's slot ${slot.key} has no feed place`);
    const place = { postseason: feedPlace.seasonType !== 'REGULAR_SEASON', week: feedPlace.place ?? Number.NaN };
    nfl.schedule(year, place, nfl.teams[index % nfl.teams.length], nfl.teams[(index + 1) % nfl.teams.length], new Date(firstKickoff + index * 1000));
  });
  // The golf season's one tournament, tomorrow.
  const [golfSlot] = pga.slots;
  const tournament = golf.schedule(year, golfSlot.name ?? golfSlot.key, vendorDay(new Date(Date.now() + DAY_MS)));

  const footballEvents = (await syncAndRelease(active, football, runAutoReleaseSweep)).filter((event) => event.status !== 'DRAFT');
  const golfEvent = (await syncAndRelease(active, pga, runAutoReleaseSweep)).find((event) => event.status !== 'DRAFT');
  if (!golfEvent) throw new Error('The golf tournament was not released');
  expect(unexpected(await openFindings(active.admin))).toEqual([]);
  const weekKey = football.slots.filter((slot) => slot.place?.seasonType === 'REGULAR_SEASON')[2].key;
  const weekEventId = (await seasonSlots(active.admin, football)).find((slot) => slot.key === weekKey)?.sportEventId;
  if (!weekEventId || !footballEvents.some((event) => event.id === weekEventId)) throw new Error(`Week ${weekKey} has no released event`);

  // Each league plays a pick'em on one NFL week and a tiered golf roster: a BEST member backs the
  // home side and picks the best of the field, a WORST member the away side and the worst.
  const cast = await seasonCast(active, 'Season Suite Year');
  const plays: Array<{ castLeague: CastLeague; pickEm: { id: string }; roster: { id: string } }> = [];
  for (const castLeague of cast) {
    const { commissioner: { client: commissioner }, leagueId, leans } = castLeague;
    const pickEm = await contestFromSetup(commissioner, leagueId, football.id, 'nfl-pick-em-straight-up', [weekEventId], `${castLeague.name} pick'em`);
    const [pickEmSlot] = await coveredSlots(commissioner, pickEm.id);
    for (const [member, lean] of leans) await pickSlot(member, pickEm.id, await enter(member, pickEm.id), pickEmSlot.contestSeasonSlotId, lean === 'BEST' ? 'HOME' : 'AWAY', true);
    const roster = await contestFromSetup(commissioner, leagueId, pga.id, 'golf-tiered-pick-6-all-count', [golfEvent.id], `${castLeague.name} golf`);
    const entrySlotId = await entrySlotOf(commissioner, roster.id);
    for (const [member, lean] of leans) await pickRoster(member, roster.id, await enter(member, roster.id), entrySlotId, lean);
    plays.push({ castLeague, pickEm, roster });
  }

  // The vendor brings the NFL's games forward to kick off now; they are all played and the pick'ems settle.
  await kickOffNow(active, football, footballEvents.map((event) => event.id), (to) => nfl.bringForward(nfl.games, to));
  for (const game of nfl.games) nfl.play(game, 'final', 24, 17);
  await syncScores(active, footballEvents.map((event) => event.id));
  for (const { castLeague, pickEm } of plays) {
    const winners = await settledWinners(castLeague, year, [pickEm.id], 60_000);
    expect(winners(pickEm.id)).toEqual(keysLeaning(castLeague, 'BEST'));
  }

  // However late the year's check runs, the golf rosters are not final yet: the year waits.
  const closeAt = new Date(Date.now() + YEAR_CHECK_AT_MS);
  await active.whileStopped(() => runChampionshipYearCheck(closeAt));
  await awaitJobsIdle(active.admin, new Date(Date.now() - 60_000));
  for (const { castLeague } of plays) {
    const { championship } = await must(getChampionship({ client: castLeague.commissioner.client, path: { id: castLeague.leagueId, year } }), `Read ${castLeague.name}'s open year`);
    expect([championship.isOver, championship.contestsToGo]).toEqual([false, 1]);
  }

  // The vendor brings the tournament forward to yesterday, a day whose lock has passed in any zone, then the field finishes in its order.
  golf.start(tournament, vendorDay(new Date(Date.now() - DAY_MS)));
  await syncEvents(active, pga);
  golf.finish(tournament, golf.golfers);
  await syncScores(active, [golfEvent.id]);
  for (const { castLeague, roster } of plays) {
    const winners = await settledWinners(castLeague, year, [roster.id], 60_000);
    expect(winners(roster.id)).toEqual(keysLeaning(castLeague, 'BEST'));
    // The golf season's cup counts the roster, and crowns on its own once its one tournament is final.
    const { cups } = await must(listCups({ client: castLeague.commissioner.client, path: { id: castLeague.leagueId }, query: { championshipYear: year } }), `List ${castLeague.name}'s cups`);
    const seasonCup = cups.find((cup) => cup.sportLeagueId === pga.id && cup.nameKind === 'SEASON');
    expect([seasonCup?.status, seasonCup?.contests.map((contest) => contest.contestId)]).toEqual(['CROWNED', [roster.id]]);
  }

  // Now both sports are final: the check closes the year. Each league's championship counts both
  // contests, every member played both, and the BEST members, who won both, finish first.
  await active.whileStopped(() => runChampionshipYearCheck(closeAt));
  await awaitJobsIdle(active.admin, new Date(Date.now() - 60_000));
  for (const { castLeague } of plays) {
    const { championship } = await must(getChampionship({ client: castLeague.commissioner.client, path: { id: castLeague.leagueId, year } }), `Read ${castLeague.name}'s closed year`);
    expect([championship.isOver, championship.contestsCounted, championship.contestsToGo]).toEqual([true, 2, 0]);
    const keyOf = (squadId: string) => castLeague.members.find((member) => member.squadId === squadId)?.key;
    expect(championship.standings.map((standing) => [keyOf(standing.squadId), standing.played])).toEqual(expect.arrayContaining(castLeague.members.map((member) => [member.key, 2])));
    expect(championship.standings.filter((standing) => standing.position === 1).map((standing) => keyOf(standing.squadId)).sort((left, right) => (left ?? "").localeCompare(right ?? ""))).toEqual(keysLeaning(castLeague, 'BEST'));
    for (const member of castLeague.members) {
      expect(await awaitMail(active.mail, member.email, (mail) => mail.subject.includes(String(year)) && mail.subject.includes(castLeague.name))).toBeDefined();
    }
  }

  expect(unexpected(await openFindings(active.admin))).toEqual([]);
  expect(active.vendor.unscripted).toEqual([]);
  expect(active.vendor.violations).toEqual([]);
  expect(active.vendor.failures).toEqual([]);
});

/** The open findings that are not the NFL world's known warnings. */
function unexpected(findings: Awaited<ReturnType<typeof openFindings>>) {
  return findings.filter((finding) => !(finding.severity === 'WARNING' && NFL_WARNINGS.includes(finding.kind))).map((finding) => ({ kind: finding.kind, severity: finding.severity, value: finding.providerValue, names: finding.providerValueName }));
}
