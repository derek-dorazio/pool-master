/**
 * A league fed by loaded documents, with no vendor (test code, #3282): the LPGA Tour, which no
 * licensed feed serves, switched on and synced from a league of the provider that takes documents.
 * A root admin makes the provider league, writes the identity mappings and loads the Season's
 * events, the tournament's field and its scores as documents; the same sync jobs, release sweep,
 * contests, locks and settlement run as for a vendor's league. The fake vendor is started, as for
 * every row, and must never be asked for anything. See `season.season.ts` for what the suite
 * proves and `README.md` for how a run is built.
 */
import {
  getContestLeaderboard,
  getSportLeagueSeasonScheduleState,
  listEvents,
  listSportLeagueSyncs,
} from '@poolmaster/contract/sdk';
import { awaitJobsIdle, must } from './harness';
import { contestFromSetup, enter, entrySlotOf, keysLeaning, openFindings, pickRoster, SCHEDULE_AHEAD_MS, seasonCast, settledWinners, type Member } from './journey';
import { loadedGolfLeague, PAR, strokesOf } from './loaded-golf';
import { SeasonRun } from './run';
import { runAutoReleaseSweep } from './sweeps';
import { scoreOfText } from '../support/score-text';

const TIERED = 'golf-tiered-pick-6-all-count';
const PROVIDER_LEAGUE_CODE = 'season-suite-tour';
const TOURNAMENT_ID = 'season-suite-open';
const ROUNDS = [1, 2, 3, 4] as const;

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

test('a league with no licensed feed is set up, entered, played and settled from loaded documents through the API, and a document loaded twice changes nothing', async () => {
  run = await SeasonRun.start([], () => ({}));
  const admin = run.admin;
  const { league, year, load, eventsDocument, fieldDocument, scoresDocument } = await loadedGolfLeague(run, PROVIDER_LEAGUE_CODE);
  const [slot] = league.slots;
  // The identity mapping names each slot by its own key.
  expect([slot.matchType, slot.providerValue]).toEqual(['PROVIDER_CODE', slot.key]);

  const { syncs } = await must(listSportLeagueSyncs({ client: run.admin, path: { sportLeagueId: league.id } }), 'Read the league\'s Syncs rows');
  expect(syncs.map((sync) => [sync.mode, sync.action])).toEqual(syncs.map(() => ['ON_LOAD', 'LOAD_DOCUMENT']));

  const tournament = { externalId: TOURNAMENT_ID, name: 'Season Suite Open', slotKey: slot.key };
  const loadTournament = async (start: Date) => {
    const at = { ...tournament, start, rounds: ROUNDS.length };
    await load(eventsDocument([at]), 'Load the Season\'s events');
    const schedule = await must(getSportLeagueSeasonScheduleState({ client: admin, path: { sportLeagueId: league.id, sportLeagueSeasonId: league.seasonId } }), 'Read the Season\'s stated schedule');
    expect([schedule.scheduleState, schedule.adminOverrideId]).toEqual(['COMPLETE', null]);
    // An event the sync could not place would show here, before the field is refused for want of it.
    expect((await openFindings(admin)).map((finding) => finding.kind)).toEqual([]);
    await load(fieldDocument(at), 'Load the tournament\'s field');
  };

  // A Season made on a provider whose syncs start on load queues no events sync and raises no
  // finding: its events row has not run, and says so itself. The first EVENTS load syncs it.
  await awaitJobsIdle(run.admin, new Date(0));
  expect(await openFindings(run.admin)).toEqual([]);
  const { syncs: beforeLoad } = await must(listSportLeagueSyncs({ client: run.admin, path: { sportLeagueId: league.id } }), 'Read the league\'s Syncs rows before any load');
  expect(beforeLoad.filter((sync) => sync.kind === 'EVENTS').map((sync) => [sync.health, sync.lastRun])).toEqual([['NOT_RUN_YET', null]]);
  // The tournament is scheduled ahead, so its contests take entries; the release sweep releases it.
  await loadTournament(new Date(Date.now() + SCHEDULE_AHEAD_MS));
  const since = new Date();
  await run.whileStopped(runAutoReleaseSweep);
  await awaitJobsIdle(run.admin, since);
  const { events } = await must(listEvents({ client: run.admin, query: { sportLeagueId: league.id } }), 'List the league\'s events');
  const event = events.find((each) => each.status !== 'DRAFT');
  if (!event) throw new Error(`The tournament was not released: ${JSON.stringify(events.map((each) => [each.name, each.status]))}`);
  expect(await openFindings(run.admin)).toEqual([]);

  const cast = await seasonCast(run, 'Season Suite Documents');
  const winningToPar = ROUNDS.length * (strokesOf(0) - PAR);
  const guessOf = (castLeague: (typeof cast)[number], member: Member) => (member === castLeague.tieBreaker ? winningToPar : undefined);
  const plays = [];
  for (const castLeague of cast) {
    const { commissioner: { client: commissioner }, leagueId, leans } = castLeague;
    const contest = await contestFromSetup(commissioner, leagueId, league.id, TIERED, [event.id], `${castLeague.name} ${TIERED}`);
    const entrySlotId = await entrySlotOf(commissioner, contest.id);
    for (const [member, lean] of leans) await pickRoster(member, contest.id, await enter(member, contest.id), entrySlotId, lean, guessOf(castLeague, member));
    plays.push({ castLeague, contest });
  }

  // The next documents bring the tournament forward to now, as a tournament moved earlier would be, then state it played and final.
  await loadTournament(new Date(Date.now() - 60_000));
  const scores = scoresDocument(tournament, ROUNDS, { final: true });
  await load(scores, 'Load the tournament\'s scores');
  expect(await openFindings(run.admin)).toEqual([]);

  const totals = new Map<string, number | null>();
  const board = async (castLeague: (typeof cast)[number], contestId: string) => must(getContestLeaderboard({ client: castLeague.commissioner.client, path: { contestId } }), `Read ${castLeague.name}'s leaderboard`);
  for (const { castLeague, contest } of plays) {
    const winners = await settledWinners(castLeague, year, [contest.id], 60_000);
    // A league's tie breaker guessed the winner's score exactly; with none, its BEST members share the win.
    expect(winners(contest.id)).toEqual(castLeague.tieBreaker ? [castLeague.tieBreaker.key] : keysLeaning(castLeague, 'BEST'));
    for (const entry of (await board(castLeague, contest.id)).entries) totals.set(entry.entryId, scoreOfText(entry.totalScoreText));
  }

  // The same document again is the same answer: nothing is corrected, so nothing re-settles and no finding is raised.
  await load(scores, 'Load the same scores again');
  expect(await openFindings(run.admin)).toEqual([]);
  for (const { castLeague, contest } of plays) {
    const { entries } = await board(castLeague, contest.id);
    expect(entries.map((entry) => [entry.entryId, scoreOfText(entry.totalScoreText)])).toEqual(entries.map((entry) => [entry.entryId, totals.get(entry.entryId)]));
  }

  // Nothing was read from a vendor: every fact of the league came in as a document.
  expect([run.vendor.unscripted, run.vendor.violations, run.vendor.failures]).toEqual([[], [], []]);
});
