import { StartPrecision } from '@poolmaster/shared/domain';
/**
 * A league fed by loaded documents, with no vendor (test code, #3282): the LPGA Tour, which no
 * licensed feed serves, switched on and synced from a league of the provider that takes documents.
 * A root admin makes the provider league, writes the identity mappings and loads the Season's
 * events, the tournament's field and its scores as documents; the same sync jobs, release sweep,
 * contests, locks and settlement run as for a vendor's league. The fake vendor is started, as for
 * every row, and must never be asked for anything. See `season.season.ts` for what the suite
 * proves and `README.md` for how a run is built.
 */
import { PROVIDER_DOCUMENT_SHAPE_VERSIONS } from '@poolmaster/shared/dto';
import {
  createProviderLeague,
  getContestLeaderboard,
  getSportLeagueSeasonScheduleState,
  listEvents,
  listProviders,
  listSportLeagues,
  listSportLeagueSyncs,
  loadProviderDocument,
  selectSyncProviders,
  type LoadProviderDocumentData,
  updateSportLeague,
  writeSportLeagueProviderIdentityMappings,
} from '@poolmaster/contract/sdk';
import { awaitJobsIdle, must } from './harness';
import { addSeasonSyncedFrom, championshipYearOfItsOwn, contestFromSetup, enter, entrySlotOf, keysLeaning, openFindings, pickRoster, SCHEDULE_AHEAD_MS, seasonCast, settledWinners, type Member } from './journey';
import { SeasonRun } from './run';
import { runAutoReleaseSweep } from './sweeps';

type DocumentBody = LoadProviderDocumentData['body'];

const HOUR_MS = 60 * 60 * 1000;
const TIERED = 'golf-tiered-pick-6-all-count';
const PROVIDER_LEAGUE_CODE = 'season-suite-tour';
const TOURNAMENT_ID = 'season-suite-open';
const GOLFER_COUNT = 30;
const PAR = 72;
const ROUNDS = [1, 2, 3, 4] as const;
/** The field in finishing order: the first is ranked first and scores best in every round. */
const GOLFERS = Array.from({ length: GOLFER_COUNT }, (_unused, index) => ({ externalId: `golfer-${String(index + 1)}`, firstName: 'Golfer', lastName: `Number ${String(index + 1)}`, ranking: index + 1 }));
/** Each golfer's score in every round: four under par for the first, a stroke more for each after. */
const strokesOf = (index: number) => PAR - 4 + index;

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

test('a league with no licensed feed is set up, entered, played and settled from loaded documents through the API, and a document loaded twice changes nothing', async () => {
  run = await SeasonRun.start([], () => ({}));
  const admin = run.admin;
  const load = async (document: DocumentBody, what: string) => {
    const since = new Date();
    await must(loadProviderDocument({ client: admin, body: document }), what);
    await awaitJobsIdle(admin, since);
  };

  // The provider that takes documents is the one the API never calls and that names our own keys.
  const provider = (await must(listProviders({ client: admin }), 'List the providers')).providers.map((each) => each.settings).find((settings) => settings.connection === null && settings.namesOurKeys);
  if (!provider) throw new Error('The reference data has no provider that takes documents');
  const { league: providerLeague } = await must(createProviderLeague({
    client: admin, path: { providerId: provider.id },
    body: { code: PROVIDER_LEAGUE_CODE, name: 'Season suite tour', sport: 'GOLF', quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 1 },
  }), 'Make the provider league');

  // The league is off for want of a feed: the root admin switches it on and syncs it from the provider league.
  const { sportLeagues } = await must(listSportLeagues({ client: admin }), 'List the sport leagues');
  const lpga = sportLeagues.find((each) => each.urlSegment === 'lpga');
  if (!lpga) throw new Error('No sport league at lpga');
  await must(selectSyncProviders({ client: admin, path: { sportLeagueId: lpga.id }, body: { providerLeagueId: providerLeague.id } }), 'Sync the league from the provider league');
  await must(updateSportLeague({ client: admin, path: { sportLeagueId: lpga.id }, body: { isActive: true } }), 'Switch the league on');
  const { added } = await must(writeSportLeagueProviderIdentityMappings({ client: admin, path: { sportLeagueId: lpga.id } }), 'Write the identity mappings');
  expect(added.slots).toBeGreaterThan(0);
  const year = await championshipYearOfItsOwn(admin);
  const league = await addSeasonSyncedFrom(run, 'lpga', { id: providerLeague.id, code: PROVIDER_LEAGUE_CODE }, year);
  const [slot] = league.slots;
  // The identity mapping names each slot by its own key.
  expect([slot.matchType, slot.providerValue]).toEqual(['PROVIDER_CODE', slot.key]);

  const { syncs } = await must(listSportLeagueSyncs({ client: run.admin, path: { sportLeagueId: league.id } }), 'Read the league\'s Syncs rows');
  expect(syncs.map((sync) => [sync.mode, sync.action])).toEqual(syncs.map(() => ['ON_LOAD', 'LOAD_DOCUMENT']));

  const source = { providerCode: provider.code, providerLeagueCode: PROVIDER_LEAGUE_CODE } as const;
  const tournamentAt = (start: Date) => {
    const startDate = start.toISOString();
    const endDate = new Date(start.getTime() + 2 * HOUR_MS).toISOString();
    return { idKind: 'EVENT' as const, externalId: TOURNAMENT_ID, name: 'Season Suite Open', startDate, end: { at: endDate, precision: StartPrecision.DATE_TIME }, rounds: ROUNDS.length, providerSlots: [{ place: { matchType: 'PROVIDER_CODE' as const, code: slot.key }, startsAt: startDate, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: endDate, endsAtPrecision: StartPrecision.DATE_TIME }] };
  };
  const loadTournament = async (start: Date) => {
    const tournament = tournamentAt(start);
    // The league publishes its one tournament as the Season's whole schedule (#2644): the document
    // states it, so the Season's cup needs no root admin to state it.
    await load({ ...source, shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS.EVENTS, kind: 'EVENTS', providerSeasonId: String(year), events: [tournament], scheduleState: 'COMPLETE' }, 'Load the Season\'s events');
    const schedule = await must(getSportLeagueSeasonScheduleState({ client: admin, path: { sportLeagueId: league.id, sportLeagueSeasonId: league.seasonId } }), 'Read the Season\'s stated schedule');
    expect([schedule.scheduleState, schedule.adminOverrideId]).toEqual(['COMPLETE', null]);
    // An event the sync could not place would show here, before the field is refused for want of it.
    expect((await openFindings(admin)).map((finding) => finding.kind)).toEqual([]);
    await load({ ...source, shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS.FIELD, kind: 'FIELD', eventReadId: TOURNAMENT_ID, event: { ...tournament, participants: GOLFERS.map((golfer) => ({ ...golfer, name: `${golfer.firstName} ${golfer.lastName}` })) } }, 'Load the tournament\'s field');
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
  const scores: DocumentBody = {
    ...source, shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS.SCORES, kind: 'SCORES', eventReadId: TOURNAMENT_ID,
    scores: {
      category: 'GOLF', externalEventId: TOURNAMENT_ID, final: true,
      rounds: GOLFERS.flatMap((golfer, index) => ROUNDS.map((round) => ({ participantExternalId: golfer.externalId, round, strokes: strokesOf(index), scoreToPar: strokesOf(index) - PAR, thru: 18, status: 'FINISHED' as const }))),
    },
  };
  await load(scores, 'Load the tournament\'s scores');
  expect(await openFindings(run.admin)).toEqual([]);

  const totals = new Map<string, number | null>();
  const board = async (castLeague: (typeof cast)[number], contestId: string) => must(getContestLeaderboard({ client: castLeague.commissioner.client, path: { contestId } }), `Read ${castLeague.name}'s leaderboard`);
  for (const { castLeague, contest } of plays) {
    const winners = await settledWinners(castLeague, year, [contest.id], 60_000);
    // A league's tie breaker guessed the winner's score exactly; with none, its BEST members share the win.
    expect(winners(contest.id)).toEqual(castLeague.tieBreaker ? [castLeague.tieBreaker.key] : keysLeaning(castLeague, 'BEST'));
    for (const entry of (await board(castLeague, contest.id)).entries) totals.set(entry.entryId, entry.totalScore ?? null);
  }

  // The same document again is the same answer: nothing is corrected, so nothing re-settles and no finding is raised.
  await load(scores, 'Load the same scores again');
  expect(await openFindings(run.admin)).toEqual([]);
  for (const { castLeague, contest } of plays) {
    const { entries } = await board(castLeague, contest.id);
    expect(entries.map((entry) => [entry.entryId, entry.totalScore ?? null])).toEqual(entries.map((entry) => [entry.entryId, totals.get(entry.entryId)]));
  }

  // Nothing was read from a vendor: every fact of the league came in as a document.
  expect([run.vendor.unscripted, run.vendor.violations, run.vendor.failures]).toEqual([[], [], []]);
});
