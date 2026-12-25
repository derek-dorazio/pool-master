/**
 * A league whose scores move to loaded documents while its events and field stay with the vendor
 * (test code, #3288): the PGA TOUR synced from the fake vendor, a league of members, a tiered
 * contest picked, then the root admin re-maps the league's scores onto a league of the provider
 * that takes documents and moves that one sync there. The tournament is brought forward and
 * started by the vendor, and its scores come in as a document naming our own event and golfer ids,
 * with no field document and no mapping step of the admin's: the re-map wrote the ids. The
 * contests settle as for a vendor's scores. See `season.season.ts` for what the suite proves and
 * `README.md` for how a run is built.
 */
import {
  createProviderLeague,
  getContestLeaderboard,
  listProviders,
  loadProviderDocument,
  previewSyncProviderChange,
  queueProviderRemap,
  selectSyncProviders,
  type LoadProviderDocumentData,
} from '@poolmaster/contract/sdk';
import { awaitJobsIdle, must, sleep } from './harness';
import { addSyncedSeason, championshipYearOfItsOwn, contestFromSetup, enter, entrySlotOf, keysLeaning, openFindings, pickRoster, seasonCast, settledWinners, syncAndRelease, syncEvents, type Member } from './journey';
import { SeasonRun } from './run';
import { runAutoReleaseSweep } from './sweeps';
import { GolfWorld, vendorDay } from './world/golf-world';

type DocumentBody = LoadProviderDocumentData['body'];

const DAY_MS = 24 * 60 * 60 * 1000;
/** Time the row needs from its start to the last pick, with room to spare. */
const PICKING_ROOM_MS = 20 * 60 * 1000;
/** The default tiered roster: the best four of six golfers count. */
const TIERED = 'golf-tiered-pick-6';
const PROVIDER_LEAGUE_CODE = 'season-suite-split-tour';
const PAR = 72;
const ROUNDS = [1, 2, 3, 4] as const;
/** Each golfer's score in every round, in the field's order: four under par for the first, a stroke more for each after. */
const strokesOf = (index: number) => PAR - 4 + index;

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

test('a vendor-fed golf league moves its scores to loaded documents through a re-map, and its contests settle from a scores document naming our own ids', async () => {
  // The tournament is set for tomorrow, so its picks close at the coming midnight UTC.
  const untilMidnight = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() + 1) - Date.now();
  if (untilMidnight < PICKING_ROOM_MS) await sleep(untilMidnight + 60_000);
  const world = new GolfWorld(30);
  run = await SeasonRun.start(['pga'], () => world.routes());
  const admin = run.admin;
  const year = await championshipYearOfItsOwn(admin);
  const league = await addSyncedSeason(run, 'pga', 'pga', year);
  const [slot] = league.slots;
  const tournament = world.schedule(year, slot.name ?? slot.key, vendorDay(new Date(Date.now() + DAY_MS)));

  const events = await syncAndRelease(run, league, runAutoReleaseSweep);
  expect(await openFindings(admin)).toEqual([]);
  const event = events.find((each) => each.status !== 'DRAFT');
  if (!event) throw new Error(`The tournament was not released: ${JSON.stringify(events.map((each) => [each.name, each.status]))}`);

  const cast = await seasonCast(run, 'Season Suite Split');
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

  // The root admin moves the league's scores to a league of the provider that takes documents:
  // the re-map maps the league to it, writes our own ids there and raises nothing.
  const provider = (await must(listProviders({ client: admin }), 'List the providers')).providers.map((each) => each.settings).find((settings) => settings.connection === null && settings.namesOurKeys);
  if (!provider) throw new Error('The reference data has no provider that takes documents');
  const { league: documents } = await must(createProviderLeague({
    client: admin, path: { providerId: provider.id },
    body: { code: PROVIDER_LEAGUE_CODE, name: 'Season suite split tour', sport: 'GOLF', quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 48 },
  }), 'Make the provider league');
  const scoresOnly = { syncKinds: ['SCORES' as const] };
  let since = new Date();
  await must(queueProviderRemap({ client: admin, path: { sportLeagueId: league.id }, body: { syncProviderLeagueId: documents.id, ...scoresOnly } }), 'Re-map the league\'s scores onto the provider league');
  await awaitJobsIdle(admin, since);
  expect(await openFindings(admin)).toEqual([]);
  const change = await must(previewSyncProviderChange({ client: admin, path: { sportLeagueId: league.id }, query: { providerLeagueId: documents.id, ...scoresOnly } }), 'Preview the change');
  expect(change.state).toBe('READY');
  await must(selectSyncProviders({ client: admin, path: { sportLeagueId: league.id }, body: { providerLeagueId: documents.id, ...scoresOnly } }), 'Move the league\'s scores to the provider league');

  // The vendor brings the tournament forward to yesterday, a day whose lock has passed in any zone, and starts it; its events and field still come from the vendor.
  world.start(tournament, vendorDay(new Date(Date.now() - DAY_MS)));
  await syncEvents(run, league);

  // The scores come in as a document naming our own event and golfer ids, read off the leaderboard.
  const first = plays.at(0);
  if (!first) throw new Error('No contest was made');
  const { participants } = await must(getContestLeaderboard({ client: first.castLeague.commissioner.client, path: { contestId: first.contest.id } }), 'Read the field');
  const idOf = (displayName: string) => {
    const row = participants.find((each) => each.participant.name === displayName);
    if (!row) throw new Error(`${displayName} is not in the field`);
    return row.participant.id;
  };
  const scores: DocumentBody = {
    shapeVersion: 1, providerCode: provider.code, providerLeagueCode: PROVIDER_LEAGUE_CODE, kind: 'SCORES', eventReadId: event.id,
    scores: {
      category: 'GOLF', externalEventId: event.id, final: true,
      rounds: world.golfers.flatMap((golfer, index) => ROUNDS.map((round) => ({ participantExternalId: idOf(golfer.display_name), round, strokes: strokesOf(index), scoreToPar: strokesOf(index) - PAR, thru: 18, status: 'FINISHED' as const }))),
    },
  };
  since = new Date();
  await must(loadProviderDocument({ client: admin, body: scores }), 'Load the tournament\'s scores');
  await awaitJobsIdle(admin, since);
  expect(await openFindings(admin)).toEqual([]);

  for (const { castLeague, contest } of plays) {
    const winners = await settledWinners(castLeague, year, [contest.id], 60_000);
    // A league's tie breaker guessed the winner's score exactly; with none, its BEST members share the win.
    expect(winners(contest.id)).toEqual(castLeague.tieBreaker ? [castLeague.tieBreaker.key] : keysLeaning(castLeague, 'BEST'));
  }

  // The vendor was never asked for scores, and nothing it was asked for was off its document.
  expect([run.vendor.unscripted, run.vendor.violations, run.vendor.failures]).toEqual([[], [], []]);
});
