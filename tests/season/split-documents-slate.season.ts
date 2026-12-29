/**
 * A slate league whose scores move to loaded documents while its events and field stay with the
 * vendor (test code, #3288): the NFL synced from the fake vendor, a league of members, a pick'em on
 * one week, then the root admin re-maps the league's scores onto a league of the provider that
 * takes documents and moves that one sync there. The week's game kicks off and its final score
 * comes in as a document naming our own Season, Game and team ids, with no field document and no
 * mapping step of the admin's: the re-map wrote the ids. The pick'ems settle as for a vendor's
 * scores. See `season.season.ts` for what the suite proves and `README.md` for how a run is built.
 */
import {
  createProviderLeague,
  getEventSchedule,
  listProviders,
  loadProviderDocument,
  previewSyncProviderChange,
  queueProviderRemap,
  selectSyncProviders,
  type GamePicksResponse,
  type LoadProviderDocumentData,
} from '@poolmaster/contract/sdk';
import { awaitJobsIdle, must } from './harness';
import { addSyncedSeason, championshipYearOfItsOwn, contestFromSetup, coveredSlots, enter, keysLeaning, kickOffNow, openFindings, pickSlot, SCHEDULE_AHEAD_MS, seasonCast, seasonSlots, settledWinners, syncAndRelease } from './journey';
import { SeasonRun } from './run';
import { runAutoReleaseSweep } from './sweeps';
import { NflWorld, type NflGameRow } from './world/nfl-world';

type DocumentBody = LoadProviderDocumentData['body'];

const PROVIDER_LEAGUE_CODE = 'season-suite-split-nfl';
/** The NFL's warnings that are the world's, not defects (see `season.season.ts`). */
const NFL_WARNINGS = ['BRACKET_SEATS_EMPTY', 'FIELD_HAS_NO_ORDER'];

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

test('a vendor-fed slate league moves its scores to loaded documents through a re-map, and its pick\'ems settle from a scores document naming our own Season, Game and team ids', async () => {
  const nfl = new NflWorld(4);
  run = await SeasonRun.start(['nfl'], () => nfl.routes());
  const admin = run.admin;
  const year = await championshipYearOfItsOwn(admin);
  const football = await addSyncedSeason(run, 'nfl', 'nfl', year);

  // One game in every slot, all later, so the week the pick'em is on is dated and released.
  const firstKickoff = Date.now() + SCHEDULE_AHEAD_MS;
  const gameOfSlot = new Map<string, NflGameRow>();
  football.slots.forEach((slot, index) => {
    const feedPlace = slot.place;
    if (feedPlace === null) throw new Error(`The NFL's slot ${slot.key} has no feed place`);
    const place = { postseason: feedPlace.seasonType !== 'REGULAR_SEASON', week: feedPlace.place ?? Number.NaN };
    gameOfSlot.set(slot.key, nfl.schedule(year, place, nfl.teams[index % nfl.teams.length], nfl.teams[(index + 1) % nfl.teams.length], new Date(firstKickoff + index * 1000)));
  });
  const footballEvents = (await syncAndRelease(run, football, runAutoReleaseSweep)).filter((event) => event.status !== 'DRAFT');
  expect(unexpected(await openFindings(admin))).toEqual([]);
  const weekKey = football.slots.filter((slot) => slot.place?.seasonType === 'REGULAR_SEASON')[2].key;
  const weekEventId = (await seasonSlots(admin, football)).find((slot) => slot.key === weekKey)?.sportEventId;
  if (!weekEventId || !footballEvents.some((event) => event.id === weekEventId)) throw new Error(`Week ${weekKey} has no released event`);
  const weekGame = gameOfSlot.get(weekKey);
  if (!weekGame) throw new Error(`Week ${weekKey} has no game`);

  // Each league plays a pick'em on the week: a BEST member backs the home side, a WORST member the away side.
  const cast = await seasonCast(run, 'Season Suite Split Slate');
  const plays = [];
  let picks: GamePicksResponse | undefined;
  for (const castLeague of cast) {
    const { commissioner: { client: commissioner }, leagueId, leans } = castLeague;
    const pickEm = await contestFromSetup(commissioner, leagueId, football.id, 'nfl-pick-em-straight-up', [weekEventId], `${castLeague.name} pick'em`);
    const [pickEmSlot] = await coveredSlots(commissioner, pickEm.id);
    for (const [member, lean] of leans) picks = await pickSlot(member, pickEm.id, await enter(member, pickEm.id), pickEmSlot.contestSeasonSlotId, lean === 'BEST' ? 'HOME' : 'AWAY', true);
    plays.push({ castLeague, pickEm });
  }
  if (!picks) throw new Error('No pick was made');

  // The vendor brings the week's game forward to kick off now; its events and field still come from the vendor.
  await kickOffNow(run, football, [weekEventId], (to) => nfl.bringForward([weekGame], to));

  // The root admin moves the league's scores to a league of the provider that takes documents:
  // the re-map maps the league to it, writes our own ids there and raises nothing.
  const provider = (await must(listProviders({ client: admin }), 'List the providers')).providers.map((each) => each.settings).find((settings) => settings.connection === null && settings.namesOurKeys);
  if (!provider) throw new Error('The reference data has no provider that takes documents');
  const { league: documents } = await must(createProviderLeague({
    client: admin, path: { providerId: provider.id },
    body: { code: PROVIDER_LEAGUE_CODE, name: 'Season suite split NFL', sport: 'FOOTBALL', quietAfterMinutes: 240, typicalGameMinutes: 200, statCorrectionHours: 1 },
  }), 'Make the provider league');
  const scoresOnly = { syncKinds: ['SCORES' as const] };
  let since = new Date();
  await must(queueProviderRemap({ client: admin, path: { sportLeagueId: football.id }, body: { syncProviderLeagueId: documents.id, ...scoresOnly } }), 'Re-map the league\'s scores onto the provider league');
  await awaitJobsIdle(admin, since);
  expect(unexpected(await openFindings(admin))).toEqual([]);
  const change = await must(previewSyncProviderChange({ client: admin, path: { sportLeagueId: football.id }, query: { providerLeagueId: documents.id, ...scoresOnly } }), 'Preview the change');
  expect(change.state).toBe('READY');
  await must(selectSyncProviders({ client: admin, path: { sportLeagueId: football.id }, body: { providerLeagueId: documents.id, ...scoresOnly } }), 'Move the league\'s scores to the provider league');

  // The week's final score comes in as a document under our Season's id, naming our Game and team ids.
  const { matches } = await must(getEventSchedule({ client: admin, path: { eventId: weekEventId } }), 'Read the week\'s games');
  const games = picks.games.map((pickGame) => {
    const match = matches.find((each) => each.id === pickGame.sportEventRoundMatchId);
    const game = match?.games.find((each) => each.gameNumber === 1);
    const teamOf = (homeAway: 'HOME' | 'AWAY') => pickGame.sides.find((side) => side.homeAway === homeAway)?.team?.participantId;
    const home = teamOf('HOME');
    const away = teamOf('AWAY');
    if (!game || !home || !away) throw new Error(`Match ${pickGame.sportEventRoundMatchId} has no Game or no two teams`);
    return { providerGameId: game.id, homeTeamExternalId: home, awayTeamExternalId: away, state: 'FINAL' as const, homeScore: 24, awayScore: 17 };
  });
  expect(games.length).toBeGreaterThan(0);
  const scores: DocumentBody = {
    shapeVersion: 1, providerCode: provider.code, providerLeagueCode: PROVIDER_LEAGUE_CODE, kind: 'SCORES', eventReadId: football.seasonId,
    scores: { category: 'GAME', games },
  };
  since = new Date();
  const loaded = await must(loadProviderDocument({ client: admin, body: scores }), 'Load the week\'s scores');
  expect(loaded.gamesNotHeld).toEqual([]);
  await awaitJobsIdle(admin, since);
  expect(unexpected(await openFindings(admin))).toEqual([]);

  for (const { castLeague, pickEm } of plays) {
    const winners = await settledWinners(castLeague, year, [pickEm.id], 60_000);
    expect(winners(pickEm.id)).toEqual(keysLeaning(castLeague, 'BEST'));
  }

  // Nothing the vendor was asked for was off its document.
  expect([run.vendor.unscripted, run.vendor.violations, run.vendor.failures]).toEqual([[], [], []]);
});

/** The open findings that are not the NFL world's known warnings. */
function unexpected(findings: Awaited<ReturnType<typeof openFindings>>) {
  return findings.filter((finding) => !(finding.severity === 'WARNING' && NFL_WARNINGS.includes(finding.kind))).map((finding) => ({ kind: finding.kind, severity: finding.severity, value: finding.providerValue, reason: finding.reason }));
}
