/**
 * The NFL's own playoff set-up against a played postseason (test code, #3290 slice H, #3291): the
 * committed NFL playoffs set is sent to a fresh site as the QA load sends it, a league runs a
 * contest from the NFL's default tiered setup and a member picks a team from each seed tier, and
 * the set is then played to its last document. The contest scores each team for the games it won,
 * a bye counting as a win, and settles; a Clutch Card over the whole playoffs, its players' lines
 * read from every Game's box score, settles too (#3721). The league's reference rows (its reseeded rounds, seed
 * groups and seats, seed-range tiers, quarter periods and contest setups) are the migrations' own:
 * nothing here copies or makes one.
 */
import { gameResultOf } from '../support/game-results';
import {
  getContest, getContestLeaderboard, getEvent, getEventSchedule, getEventSlotTierSettings, listContestConfigTemplates, listEventParticipants, listSportLeagues,
  releaseEvent, replaceEventSlotTiers, saveGameSideLine, selectContestPick, submitContestEntry, updateEventParticipantGolfRoundScore,
} from '@poolmaster/contract/sdk';
import { ContestFormat, ContestStatus, ContestType, Sport } from '@poolmaster/shared/domain';
import { loadedOffsetOf, playedThrough, readCommittedSet, sendDocumentSet, SendOutcome, WEEK_MS } from '@poolmaster/test-data-documents';
import { PrismaClient } from '@prisma/client';
import { sideLineBody } from '../support/match-requests';
import { awaitJobsIdle, must, SEASON_DATABASE_URL, sleep } from './harness';
import { awaitPickRoom, contestFromSetup, enter, entrySlotOf, openFindings, pickRoster, SCHEDULE_AHEAD_MS, seasonCast } from './journey';
import { ROSTER_CONTEST_TYPES, rosterJourneysOn } from './roster-journeys';
import { fieldTierCounts } from './committed-set';
import { SeasonRun } from './run';
import { scoreOfText } from '../support/score-text';
import { leagueEventAtProviderId } from '../support/league-event-reads';
import { openedLineupBoard } from '../support/opened-lineups';

const SET = 'american-football-2026-nfl-playoffs/nfl';
const PLAYOFFS = 'nfl-playoffs-2025-season';
/** What a document may answer once its set is played to the end: each is taken, or the same as one taken. */
const TAKEN = new Set<string>([SendOutcome.LOADED, SendOutcome.UNCHANGED, SendOutcome.SUPERSEDED, SendOutcome.RELEASED]);

/**
 * The players with a line in each Game, by round and match, as ESPN's box scores and nflverse's
 * player stats agree (#3721). Every position is rostered (#3715), so the three fullbacks' lines and
 * two offensive tackles' count too, though no field picks those positions.
 */
const BOX_SCORE_PLAYERS: ReadonlyArray<readonly [number, number, number]> = [
  [1, 1, 19], [1, 2, 18], [1, 3, 19], [1, 4, 21], [1, 5, 16], [1, 6, 16],
  [2, 1, 21], [2, 2, 17], [2, 3, 19], [2, 4, 20],
  [3, 1, 18], [3, 2, 15], [4, 1, 17],
];

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

test('scores and settles an entry on the played NFL playoffs from the NFL\'s default tiered template, a bye counting as a win', async () => {
  const started = await SeasonRun.start([], () => ({}));
  run = started;
  const a = started.admin;
  const committed = readCommittedSet(SET);

  // --- The playoffs load as a draft, with their field seated ---------------------------------------
  await sendDocumentSet(committed, { client: a, now: () => new Date(), firstStartAfterMs: SCHEDULE_AHEAD_MS });
  const { sportLeagues } = await must(listSportLeagues({ client: a }), 'List the sport leagues');
  const nfl = sportLeagues.find((league) => league.urlSegment === committed.manifest.sportLeagueUrlSegment);
  if (nfl === undefined) throw new Error('The reference data has no NFL');
  const eventOf = async () => {
    const found = await leagueEventAtProviderId(a, nfl.id, committed.provider, PLAYOFFS);
    if (found === undefined) throw new Error('The playoffs did not load');
    return (await must(getEvent({ client: a, path: { eventId: found.id } }), 'Read the playoffs')).event;
  };
  const draft = await eventOf();
  const eventId = draft.id;
  // The postseason is one event of its competition, which names it (#3747): never its first slot's name.
  expect([draft.name, draft.weekName]).toEqual(['NFL Playoffs', null]);

  // --- The NFL's tiers are seed ranges (#2160): its tiers have nothing to set ---------------------
  const slotId = (await must(getEvent({ client: a, path: { eventId } }), 'Read the draft')).event.tierSets.find((each) => each.isTierSetSlot)?.seasonSlotId ?? '';
  const slotPath = { eventId, seasonSlotId: slotId };
  expect(await must(getEventSlotTierSettings({ client: a, path: slotPath }), 'Read the tier settings')).toEqual({ tierCount: 3, tierSize: null, lastTier: null, lastTierMax: null, changeRefusal: 'SPORT_EVENT_TIERS_BY_RANGES' });
  const sized = await replaceEventSlotTiers({ throwOnError: false, client: a, path: slotPath, body: { tierCount: 3, tierSize: 4, lastTier: 'ALL_REMAINING' } });
  expect([sized.response?.status, sized.error?.error.code]).toEqual([409, 'SPORT_EVENT_TIERS_BY_RANGES']);

  await must(releaseEvent({ client: a, path: { eventId } }), 'Release the playoffs');
  const event = (await must(getEvent({ client: a, path: { eventId } }), 'Read the playoffs')).event;
  expect([event.status, event.roundCount]).toEqual(['SCHEDULED', 4]);
  const field = (await must(listEventParticipants({ client: a, path: { eventId } }), 'Read the field')).participants;
  expect([event.participantCount, field.length]).toEqual([14, 14]);
  // Two conferences of seven seeds, tiered as seeds 1 and 2, seeds 3 and 4, and the rest (#4367).
  expect(await fieldTierCounts(eventId)).toEqual([[1, 4], [2, 4], [3, 6]]);
  const rowOf = (team: string) => {
    const row = field.find((each) => each.participant.name === team);
    if (row === undefined) throw new Error(`${team} is not in the field`);
    return row.id;
  };

  // --- A contest from the NFL's default template ----------------------------------------------
  const north = (await seasonCast(started, 'nfl-set')).at(0);
  const commissioner = north?.commissioner;
  const member = north?.members.at(1);
  if (north === undefined || commissioner === undefined || member === undefined) throw new Error('The cast has no league with a member');
  const nflTemplates = (await must(listContestConfigTemplates({ client: commissioner.client, query: { sportLeagueId: nfl.id } }), 'List the NFL\'s setups')).templates;
  // A bye counts as a win where a setup scores the teams an entry holds, never where it scores picks (#2170).
  const doubling = nflTemplates.find((template) => template.templateKey === 'nfl-random-draw-doubling');
  expect(doubling?.byeCountsAsWin).toBe(true);
  const predictions = nflTemplates.filter((template) => template.contestFormat === ContestFormat.PREDICTION);
  expect(predictions.length).toBeGreaterThan(0);
  expect(predictions.every((template) => !template.byeCountsAsWin)).toBe(true);
  const templates = nflTemplates.filter((template) => template.contestFormat === ContestFormat.ROSTER);
  // The three Clutch Card setups are offered too: the test data provider sends player stats.
  expect(templates.map((template) => template.templateKey).sort()).toEqual([
    'nfl-budget-pick-3',
    'nfl-clutch-card-conference-finals', 'nfl-clutch-card-playoffs', 'nfl-clutch-card-super-bowl',
    'nfl-random-draw-doubling', 'nfl-random-draw-doubling-upset-bonus', 'nfl-random-draw-straight-up',
    'nfl-tiered-pick-3',
  ]);
  const tiered = templates.find((template) => template.isDefault && template.contestType === ContestType.TIERED);
  expect(tiered?.templateKey).toBe('nfl-tiered-pick-3');

  const contest = await contestFromSetup(commissioner.client, north.leagueId, nfl.id, 'nfl-tiered-pick-3', [eventId], 'Playoff Pool');
  expect(contest.status).toBe(ContestStatus.OPEN);
  const contestId = contest.id;

  // One team from each of the NFL's seed tiers (#2160): a 1 or 2 seed, a 3 or 4 seed, and a 5 seed or below.
  const lineup = ['Seattle Seahawks', 'Philadelphia Eagles', 'Los Angeles Rams'];
  const entryId = await enter(member, contestId);
  for (const team of lineup) {
    expect((await selectContestPick({ throwOnError: false, client: member.client, path: { contestId, entryId, sportEventParticipantId: rowOf(team) } })).response?.status).toBe(200);
  }
  const entrySlotId = await entrySlotOf(member.client, contestId);
  expect((await submitContestEntry({ body: {}, throwOnError: false, client: member.client, path: { contestId, entryId, contestSeasonSlotId: entrySlotId } })).response?.status).toBe(200);

  // A Clutch Card over the whole playoffs, from the Wild Card on (#3721): it settles only once every
  // covered Game's final box score is read, so every round's BOX_SCORES document must come.
  const card = await contestFromSetup(commissioner.client, north.leagueId, nfl.id, 'nfl-clutch-card-playoffs', [eventId], 'Playoff Clutch Card');
  const cardEntryId = await enter(member, card.id);
  await awaitPickRoom(member, card.id, cardEntryId);
  await pickRoster(member, card.id, cardEntryId, await entrySlotOf(member.client, card.id), 'BEST');

  // A tiered, a budget and a random draw contest from the NFL's setups, settled by the same play.
  const nflRosters = await rosterJourneysOn(started, Sport.FOOTBALL, nfl.id, eventId, 'NFL playoffs');

  // --- The playoffs play to the Super Bowl --------------------------------------------------------
  // The whole played set is sent once, as a site that missed the postseason is sent it (#3724):
  // each document goes in the order its moment came, and a result that finishes the round before a
  // reseeded round has the field read again, so a FIELD loaded before that result still places it.
  const offset = await loadedOffsetOf(a, committed);
  // Every game starts after the load that set its teams (#3734): the played set is one step, taken now.
  const startedAt = new Date();
  const since = new Date();
  const lastDue = [...new Set(committed.documents.flatMap(({ dueAt }) => (dueAt === null ? [] : [dueAt])))].sort().at(-1) ?? '';
  const rows = await sendDocumentSet(playedThrough(committed, { offset, steps: [{ through: lastDue, startedAt }] }), { client: a, now: () => new Date(Date.parse(lastDue) + offset.weeks * WEEK_MS), firstStartAfterMs: 0 });
  expect(rows.filter((row) => !TAKEN.has(row.outcome)).map((row) => `${row.file} ${row.kind} ${row.outcome} ${row.detail}`)).toEqual([]);
  await awaitJobsIdle(a, since);
  expect((await must(getEvent({ client: a, path: { eventId } }), 'Read the playoffs')).event.status).toBe('COMPLETED');
  // Each roster contest settled, its board ranked by each entry's best counting picks (#748), before
  // the corrections below re-settle anything.
  for (const contestType of ROSTER_CONTEST_TYPES) await nflRosters.expectSettled(contestType);
  // Each round's slot completes dated by its played games, and the EVENTS document sent again after
  // dates the round where those games are, so no completed slot is reported as changed (#3715).
  expect((await openFindings(a)).filter((finding) => finding.kind === 'SLOT_CHANGED_AFTER_COMPLETED')).toEqual([]);

  // --- The Super Bowl's quarter scores (#772): Seattle 3-0, 9-0, 12-0 and 29-13 -------------------
  const bracketOf = async () => (await must(getEventSchedule({ client: a, path: { eventId } }), 'Read the bracket')).matches;
  const superBowlOf = async () => {
    const match = (await bracketOf()).find((each) => each.roundNumber === 4 && each.matchNumber === 1);
    const game = match?.games[0];
    const seattle = match?.sides.find((side) => side.sportEventParticipantId === rowOf('Seattle Seahawks'));
    const newEngland = match?.sides.find((side) => side.sportEventParticipantId === rowOf('New England Patriots'));
    if (match === undefined || game === undefined || seattle === undefined || newEngland === undefined) throw new Error('The Super Bowl is not Seattle against New England');
    const { sideResults } = await gameResultOf(a, eventId, game.id);
    const resultOf = (sideNumber: number) => sideResults.find((side) => side.sideNumber === sideNumber);
    const quartersOf = (sideNumber: number) => resultOf(sideNumber)?.periodScores.map((period) => period.score);
    return { gameId: game.id, isNeutralSite: match.isNeutralSite, status: match.status, seattle, newEngland, seattleScore: resultOf(seattle.sideNumber)?.score, newEnglandScore: resultOf(newEngland.sideNumber)?.score, seattleQuarters: quartersOf(seattle.sideNumber), newEnglandQuarters: quartersOf(newEngland.sideNumber) };
  };
  const superBowl = await superBowlOf();
  expect([superBowl.seattleScore, superBowl.newEnglandScore]).toEqual([29, 13]);
  const asLoaded = { seattleQuarters: [3, 9, 12, 29], newEnglandQuarters: [0, 0, 0, 13] };
  expect(superBowl).toMatchObject(asLoaded);

  // --- The box scores (#2031): each decided Game's lines, from the set's BOX_SCORES documents -----
  // No route reads a Game's stat lines, so they are read from the run's own database.
  const prisma = new PrismaClient({ datasourceUrl: SEASON_DATABASE_URL });
  try {
    const all = await bracketOf();
    const statLines = await prisma.sportEventRoundMatchGamePlayerStat.findMany({
      where: { sportEventRoundMatchGameId: { in: all.flatMap((match) => match.games.map((game) => game.id)) } },
      select: { participantId: true, stat: true, value: true, sportEventRoundMatchGameId: true, player: { select: { name: true } } },
    });
    const playersIn = (roundNumber: number, matchNumber: number) => {
      const gameId = all.find((match) => match.roundNumber === roundNumber && match.matchNumber === matchNumber)?.games[0]?.id;
      return new Set(statLines.filter((row) => row.sportEventRoundMatchGameId === gameId).map((row) => row.participantId)).size;
    };
    expect(BOX_SCORE_PLAYERS.map(([roundNumber, matchNumber]) => [roundNumber, matchNumber, playersIn(roundNumber, matchNumber)])).toEqual(BOX_SCORE_PLAYERS);
    expect(statLines.filter((row) => row.player.name === 'Drake Maye' && row.sportEventRoundMatchGameId === superBowl.gameId).map((row) => [row.stat, row.value]).sort((left, right) => String(left[0]).localeCompare(String(right[0]))))
      .toEqual([['PASSING_TOUCHDOWNS', 2], ['PASSING_YARDS', 295], ['RUSHING_YARDS', 37]]);
    // A box score player loads as the participant of the id the set's roster gives them.
    const mayeMapping = await prisma.sportLeagueParticipantProviderMapping.findFirst({ where: { externalId: 'nfl-drake-maye', participant: { name: 'Drake Maye', sportLeagueId: nfl.id } }, select: { participantId: true } });
    expect(mayeMapping?.participantId).toBe(statLines.find((row) => row.player.name === 'Drake Maye')?.participantId);
  } finally {
    await prisma.$disconnect();
  }

  // Each round numbers its games from 1 (#2161): the Super Bowl is round 4's match 1.
  const superBowlPlace = { roundNumber: 4, matchNumber: 1 };
  // Seattle's line of the Super Bowl (#3284): its own points in each quarter, as loaded.
  const seattleLine = { eventId, gameId: superBowl.gameId, sideNumber: superBowl.seattle.sideNumber };
  // A fifth quarter of regulation is refused; a member may not enter a line.
  expect((await saveGameSideLine({ throwOnError: false, client: a, path: seattleLine, body: sideLineBody({ periods: [3, 6, 3, 17, 1], note: 'Read from the box score.' }) })).error?.error.code).toBe('MATCH_PERIOD_INVALID');
  expect((await saveGameSideLine({ throwOnError: false, client: member.client, path: seattleLine, body: sideLineBody({ periods: [3] }) })).response?.status).toBe(403);
  // The documents feed the game, so a line entered by hand is an override and needs its note.
  expect((await saveGameSideLine({ throwOnError: false, client: a, path: seattleLine, body: sideLineBody({ periods: [3, 6, 3, 17] }) })).error?.error.code).toBe('ADMIN_OVERRIDE_NOTE_REQUIRED');
  // Entered again as the documents state it, the line is the feed's own and is refused; it reads as before.
  const again = await saveGameSideLine({ throwOnError: false, client: a, path: seattleLine, body: sideLineBody({ periods: [3, 6, 3, 17], note: 'Read from the box score.' }) });
  expect([again.response?.status, again.error?.error.code]).toEqual([409, 'ADMIN_OVERRIDE_SAME_AS_FEED']);
  expect(await superBowlOf()).toMatchObject(asLoaded);

  // Results come only from the feed (#2074): the routes that cleared a result or a quarter's score,
  // postponed a game or replaced a withdrawn participant are gone, so even a root admin gets 404.
  const removedRoutes = await Promise.all([
    a.delete({ throwOnError: false, url: '/api/v1/events/{eventId}/bracket/rounds/{roundNumber}/matches/{matchNumber}/result', path: { eventId, ...superBowlPlace } }),
    a.delete({ throwOnError: false, url: '/api/v1/events/{eventId}/bracket/rounds/{roundNumber}/matches/{matchNumber}/periods/{periodNumber}', path: { eventId, ...superBowlPlace, periodNumber: 2 } }),
    a.post({ throwOnError: false, url: '/api/v1/events/{eventId}/bracket/rounds/{roundNumber}/matches/{matchNumber}/postpone', path: { eventId, ...superBowlPlace } }),
    a.put({
      throwOnError: false,
      url: '/api/v1/events/{eventId}/participants/{sportEventParticipantId}/replacement',
      path: { eventId, sportEventParticipantId: superBowl.newEngland.sportEventParticipantId },
      body: {},
      headers: { 'Content-Type': 'application/json' },
    }),
  ]);
  expect(removedRoutes.map((removed) => removed.response?.status)).toEqual([404, 404, 404, 404]);
  // A golfer's round is entered on a fed event too (#3284), so the NFL's is refused for its scoring family, not for being fed.
  const round = await updateEventParticipantGolfRoundScore({ throwOnError: false, client: a, path: { eventId, roundNumber: 1, sportEventParticipantId: rowOf('Seattle Seahawks') }, body: { strokes: 70, note: 'From the signed card.' } });
  expect([round.response?.status, round.error?.error.code]).toEqual([422, 'EVENT_SCORING_FAMILY_MISMATCH']);
  expect(await superBowlOf()).toMatchObject({ isNeutralSite: superBowl.isNeutralSite, status: superBowl.status, ...asLoaded });

  // --- The settled contest ----------------------------------------------------------------------
  const board = await openedLineupBoard(member.client, contestId);
  const points = Object.fromEntries(board.entries.flatMap((entry) => entry.lineup.picks).map((pick) => [pick.participantName, scoreOfText(pick.totalText)]));
  // The Seahawks' bye counts as a win, 1, then 2 + 4 + 8; the Eagles lost their first game; the Rams 1 + 2.
  expect(points).toEqual({
    'Seattle Seahawks': 15,
    'Philadelphia Eagles': 0,
    'Los Angeles Rams': 3,
  });
  expect(board.entries.map((entry) => [scoreOfText(entry.totalText), entry.displayPosition])).toEqual([[18, '1']]);
  expect((await must(getContest({ client: member.client, path: { contestId } }), 'Read the contest')).contest.status).toBe(ContestStatus.COMPLETED);
  // The Clutch Card settled once every Game's final box score loaded, its one entry first on points from its players' lines.
  // Its settle waits on each Game's final box score, looking again every two minutes, so it can come a few minutes after the rest.
  const cardStatus = async () => (await must(getContest({ client: member.client, path: { contestId: card.id } }), 'Read the Clutch Card')).contest.status;
  const settleBy = Date.now() + 300_000;
  while (await cardStatus() !== ContestStatus.COMPLETED && Date.now() < settleBy) await sleep(5_000);
  expect(await cardStatus()).toBe(ContestStatus.COMPLETED);
  const cardBoard = await must(getContestLeaderboard({ client: member.client, path: { contestId: card.id } }), 'Read the Clutch Card\'s leaderboard');
  expect(cardBoard.entries.map((entry) => [entry.displayPosition, (scoreOfText(entry.totalText) ?? 0) > 0])).toEqual([['1', true]]);
  expect([started.vendor.unscripted, started.vendor.violations, started.vendor.failures]).toEqual([[], [], []]);
}, 20 * 60 * 1000);
