/**
 * A playoff survivor pool on the NFL playoffs as played (test code, #785, #3290 slice H, #3291):
 * the committed NFL playoffs set is sent to a fresh site as the QA load sends it, a league runs
 * the NFL's playoff survivor setup on it, four teams enter, and the set is played a round at a
 * time, each round's picks going in before its games. Four rounds, the 1 seeds on a bye, the
 * Divisional round and the conference championships placed by reseeding; each round is a week of
 * the pool.
 *
 * - Dana picks the Bills, Broncos, Patriots and Seahawks, every one a winner: still in at the end.
 * - Eli picks the Chargers, who lose on Wild Card weekend: out in week 1.
 * - Fran picks the Rams and leaves the Divisional round without a pick: out in week 2.
 * - Hal picks the 49ers, Patriots and Seahawks, then meets a Super Bowl of two teams he has used:
 *   both picks are refused, and he is out in week 4.
 *
 * The same league runs the NFL's playoff pick'em with confidence points beside it (#2971 slice E):
 * every game of each round, a round a week, its picks ranked 1 to the round's game count. Dana backs
 * the home team in every game and Eli the visitor, round by round as each round's games are known:
 * six Wild Card games with the 1 seeds on a bye, then four, two, and the Super Bowl alone. Each
 * scores the confidence of every pick that came true, and the pool completes after the Super Bowl.
 */
import { getContest, getEvent, getEventBracket, getGamePicks, getPickEmLeaderboard, getSurvivorLeaderboard, listEventParticipants, releaseEvent, saveGamePicks, submitGamePicks } from '@poolmaster/contract/sdk';
import { ContestEntryStatus, ContestStatus, SurvivorWeekOutcome } from '@poolmaster/shared/domain';
import type { PlayStep } from '@poolmaster/test-data-documents';
import { weekPlaceOf } from '../functional/survivor-week-place';
import { dueMomentsOf, loadCommittedSet, playCommittedSet } from './committed-set';
import { must } from './harness';
import { contestFromSetup, coveredSlots, enter, joinCastLeague, pickSlot, seasonCast, type Backing, type Member } from './journey';
import { SeasonRun } from './run';

const SET = 'american-football-2026-nfl-playoffs/nfl';
const PLAYOFFS = 'nfl-playoffs-2025-season';
/** The day after each round's last game, as the set dates them: its documents are due before it. */
const ROUND_PLAYED_BY = ['2026-01-14', '2026-01-20', '2026-01-27', '2026-02-10'];

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

test('takes one pick per round, never the same team twice, puts an entry out after a loss, an empty round or a round with no unused team, and completes on rounds survived', async () => {
  const started = await SeasonRun.start([], () => ({}));
  run = started;
  const a = started.admin;

  // --- The NFL playoffs, released and unplayed -----------------------------------------------------
  const { committed, sportLeagueId, eventIdOf } = await loadCommittedSet(a, SET);
  const eventId = eventIdOf(PLAYOFFS);
  await must(releaseEvent({ client: a, path: { eventId } }), 'Release the playoffs');
  const field = (await must(listEventParticipants({ client: a, path: { eventId } }), 'Read the field')).participants;
  const rowOf = (team: string) => {
    const row = field.find((each) => each.participant.name === team);
    if (row === undefined) throw new Error(`${team} is not in the field`);
    return row.id;
  };
  /** A pick of the team in its game of `roundNumber`, as the bracket now stands. */
  const pickOf = async (roundNumber: number, team: string) => {
    const bracket = (await must(getEventBracket({ client: a, path: { eventId } }), 'Read the bracket')).matches;
    const row = rowOf(team);
    const game = bracket.find((match) => match.roundNumber === roundNumber && match.sides.some((side) => side.sportEventParticipantId === row));
    if (game === undefined) throw new Error(`${team} has no round ${String(roundNumber)} game`);
    return { sportEventRoundMatchId: game.id, sportEventParticipantId: row };
  };
  /** The set played through `roundNumber`'s games: every moment due by the round's end that an earlier round did not play. */
  const moments = dueMomentsOf(committed);
  /** The steps the rounds before played: an earlier round's games keep their starts (#3755). */
  let played: PlayStep[] = [];
  const playRound = async (roundNumber: number) => {
    const from = ROUND_PLAYED_BY[roundNumber - 2] ?? '';
    played = await playCommittedSet(a, committed, moments.filter((due) => due > from && due < (ROUND_PLAYED_BY[roundNumber - 1] ?? '')), played);
  };

  // --- A survivor contest on the playoffs, entered by four teams -----------------------------------
  // Only Wild Card weekend's teams are known: the later rounds' come from the results.
  const north = (await seasonCast(started, 'playoff-survivor')).at(0);
  if (north === undefined) throw new Error('The cast has no league');
  const [dana, eli, fran] = north.members;
  const players = { dana, eli, fran, hal: await joinCastLeague(started, north, 'hal') };
  const contest = await contestFromSetup(north.commissioner.client, north.leagueId, sportLeagueId, 'nfl-playoff-survivor', [eventId], 'Playoff Survivor');
  expect(contest.status).toBe(ContestStatus.OPEN);
  const contestId = contest.id;
  const entries = {} as Record<keyof typeof players, string>;
  for (const [name, player] of Object.entries(players) as Array<[keyof typeof players, Member]>) entries[name] = await enter(player, contestId);
  const covered = await coveredSlots(north.commissioner.client, contestId);
  const coveredSlotIds = covered.map((slot) => slot.contestSeasonSlotId);
  /** Each round is a week of its own (18.A0), picked and submitted on its covered slot's entry slot; covered slots come in play order. */
  const path = (name: keyof typeof players, roundNumber: number) => ({ contestId, entryId: entries[name], contestSeasonSlotId: covered[roundNumber - 1]?.entrySlotId ?? '' });
  const save = async (name: keyof typeof players, roundNumber: number, team: string) =>
    saveGamePicks({ throwOnError: false, client: players[name].client, path: path(name, roundNumber), body: { picks: [await pickOf(roundNumber, team)] } });
  const refusal = (answer: { response?: Response; error?: { error: { code: string } } }) => [answer.response?.status, answer.error?.error.code];
  /** A round's pick saved and submitted. */
  const pickRound = async (name: keyof typeof players, roundNumber: number, team: string) => {
    expect((await save(name, roundNumber, team)).error).toBeUndefined();
    expect((await must(submitGamePicks({ client: players[name].client, path: path(name, roundNumber) }), `${name} submits`)).status).toBe(ContestEntryStatus.SUBMITTED);
  };
  const board = async () => {
    const leaderboard = await must(getSurvivorLeaderboard({ client: players.eli.client, path: { contestId } }), 'Read the survivor board');
    return {
      // A week per covered slot, each a round: in play order, the contest's covered slots' (#2016).
      weeks: leaderboard.weeks.map((week) => [week.weekNumber, coveredSlotIds.indexOf(week.contestSeasonSlotId) + 1]),
      entries: Object.fromEntries(leaderboard.entries.map((entry) => [entry.entryId, [
        // The week that put it out, by its place among the board's weeks (#2634: keyed by slot).
        entry.displayPosition, entry.alive, weekPlaceOf(leaderboard, entry.eliminatedInSlotId), entry.weeksSurvived, entry.weeks.map((week) => week.outcome),
      ]])),
    };
  };

  // --- A playoff pick'em with confidence points beside it: every game, a round a week ---------------
  const pickEm = await contestFromSetup(north.commissioner.client, north.leagueId, sportLeagueId, 'nfl-playoff-pick-em-confidence', [eventId], 'Playoff Pick\'em');
  expect(pickEm.status).toBe(ContestStatus.OPEN);
  const pickEmSlots = await coveredSlots(north.commissioner.client, pickEm.id);
  expect(pickEmSlots.map((slot) => slot.slotKind)).toEqual(covered.map((slot) => slot.slotKind));
  const pickEmBacking: ReadonlyArray<readonly [Member, Backing]> = [[players.dana, 'HOME'], [players.eli, 'AWAY']];
  const pickEmEntries = new Map<Member, string>();
  for (const [player] of pickEmBacking) pickEmEntries.set(player, await enter(player, pickEm.id));
  /** Each round's games picked by each entry, as its round's picks went in: the game and its confidence, by entry. */
  const pickEmPicks = new Map<Member, Array<{ sportEventRoundMatchId: string; sportEventParticipantId: string | null; confidence: number | null }>>();
  /** A round's pick'em picks, each entry backing its side in every game and submitting, before the round is played. */
  const pickEmRound = async (roundNumber: number, games: number) => {
    for (const [player, backing] of pickEmBacking) {
      const state = await pickSlot(player, pickEm.id, pickEmEntries.get(player) ?? '', pickEmSlots[roundNumber - 1]?.entrySlotId ?? '', backing, true);
      expect([state.games.length, state.status]).toEqual([games, ContestEntryStatus.SUBMITTED]);
      // The round's picks are ranked 1 to its game count, each value once.
      expect(state.games.map((game) => game.pick?.confidence ?? null).sort((left, right) => (left ?? 0) - (right ?? 0))).toEqual(Array.from({ length: games }, (_, index) => index + 1));
      pickEmPicks.set(player, [...(pickEmPicks.get(player) ?? []), ...state.games.map((game) => ({ sportEventRoundMatchId: game.sportEventRoundMatchId, sportEventParticipantId: game.pick?.sportEventParticipantId ?? null, confidence: game.pick?.confidence ?? null }))]);
    }
  };

  // --- Wild Card weekend: one pick each, each round submitted on its own ---------------------------
  expect(refusal(await submitGamePicks({ throwOnError: false, client: players.dana.client, path: path('dana', 1) }))).toEqual([409, 'PREDICTION_ONE_PICK_REQUIRED']);
  // A 1 seed is on a bye: it has no Wild Card game to pick.
  expect(refusal(await saveGamePicks({ throwOnError: false, client: players.dana.client, path: path('dana', 1), body: { picks: [{ ...(await pickOf(1, 'Buffalo Bills')), sportEventParticipantId: rowOf('Denver Broncos') }] } })))
    .toEqual([400, 'PREDICTION_TEAM_NOT_IN_GAME']);
  for (const [name, team] of [['dana', 'Buffalo Bills'], ['eli', 'Los Angeles Chargers'], ['fran', 'Los Angeles Rams'], ['hal', 'San Francisco 49ers']] as const) {
    await pickRound(name, 1, team);
  }
  await pickEmRound(1, 6);
  await playRound(1);
  expect((await must(getEvent({ client: a, path: { eventId } }), 'Read the playoffs')).event.status).toBe('IN_PROGRESS');

  const afterWildCard = await board();
  expect(afterWildCard.weeks).toEqual([[1, 1], [2, 2], [3, 3], [4, 4]]);
  expect(afterWildCard.entries[entries.eli]).toEqual(['4', false, 1, 0, [SurvivorWeekOutcome.ELIMINATED, null, null, null]]);

  // --- The Divisional round, reseeded --------------------------------------------------------------
  expect(refusal(await save('dana', 2, 'Buffalo Bills'))).toEqual([409, 'PREDICTION_TEAM_ALREADY_USED']);
  expect(refusal(await save('eli', 2, 'Denver Broncos'))).toEqual([409, 'PREDICTION_ENTRY_ELIMINATED']);
  // Dana changes her mind: the Broncos replace the Patriots, and her Wild Card pick stays.
  await save('dana', 2, 'New England Patriots');
  const danaRound2 = await save('dana', 2, 'Denver Broncos');
  // The round shows only its own games and pick; the Wild Card pick stays on its own round.
  expect(danaRound2.data?.games.filter((game) => game.pick !== null).map((game) => game.pick?.sportEventParticipantId)).toEqual([rowOf('Denver Broncos')]);
  const danaRound1 = await must(getGamePicks({ client: players.dana.client, path: path('dana', 1) }), 'Dana reads her Wild Card pick');
  expect(danaRound1.games.filter((game) => game.pick !== null).map((game) => game.pick?.sportEventParticipantId)).toEqual([rowOf('Buffalo Bills')]);
  expect((await must(submitGamePicks({ client: players.dana.client, path: path('dana', 2) }), 'Dana submits')).status).toBe(ContestEntryStatus.SUBMITTED);
  await pickRound('hal', 2, 'New England Patriots');
  await pickEmRound(2, 4);
  await playRound(2);

  // --- The conference championships and the Super Bowl ---------------------------------------------
  await pickRound('dana', 3, 'New England Patriots');
  await pickRound('hal', 3, 'Seattle Seahawks');
  await pickEmRound(3, 2);
  await playRound(3);
  await pickRound('dana', 4, 'Seattle Seahawks');
  // Hal has used both Super Bowl teams.
  expect(refusal(await save('hal', 4, 'Seattle Seahawks'))).toEqual([409, 'PREDICTION_TEAM_ALREADY_USED']);
  expect(refusal(await save('hal', 4, 'New England Patriots'))).toEqual([409, 'PREDICTION_TEAM_ALREADY_USED']);
  await pickEmRound(4, 1);
  await playRound(4);
  expect((await must(getEvent({ client: a, path: { eventId } }), 'Read the playoffs')).event.status).toBe('COMPLETED');
  expect((await must(getContest({ client: players.eli.client, path: { contestId } }), 'Read the contest')).contest.status).toBe(ContestStatus.COMPLETED);

  // The settled board: each entry's place and the rounds it survived.
  const { SURVIVED: S, ELIMINATED: E } = SurvivorWeekOutcome;
  expect((await board()).entries).toEqual({
    [entries.dana]: ['1', true, null, 4, [S, S, S, S]],
    [entries.hal]: ['2', false, 4, 3, [S, S, S, E]],
    [entries.fran]: ['3', false, 2, 1, [S, E, null, null]],
    [entries.eli]: ['4', false, 1, 0, [E, null, null, null]],
  });

  // The pick'em settled round by round: each entry scores the confidence of every pick whose team won.
  expect((await must(getContest({ client: players.eli.client, path: { contestId: pickEm.id } }), 'Read the pick\'em')).contest.status).toBe(ContestStatus.COMPLETED);
  const playedGames = (await must(getEventBracket({ client: a, path: { eventId } }), 'Read the played bracket')).matches;
  const winnerOf = new Map(playedGames.map((match) => [match.id, match.sides.find((side) => side.outcome === 'WON')?.sportEventParticipantId ?? null]));
  const expectedPoints = (player: Member) => (pickEmPicks.get(player) ?? []).reduce((sum, pick) => sum + (winnerOf.get(pick.sportEventRoundMatchId) === pick.sportEventParticipantId ? pick.confidence ?? 0 : 0), 0);
  const pickEmBoard = await must(getPickEmLeaderboard({ client: players.eli.client, path: { contestId: pickEm.id } }), 'Read the pick\'em board');
  expect(pickEmBoard.weeks.map((week) => [week.gameCount, week.settled])).toEqual([[6, true], [4, true], [2, true], [1, true]]);
  expect(Object.fromEntries(pickEmBoard.entries.map((entry) => [entry.entryId, entry.totalPoints])))
    .toEqual(Object.fromEntries(pickEmBacking.map(([player]) => [pickEmEntries.get(player), expectedPoints(player)])));
  // Both backed some winners: the home side and the visitor each won games in these playoffs.
  expect(pickEmBacking.every(([player]) => expectedPoints(player) > 0)).toBe(true);
  expect([started.vendor.unscripted, started.vendor.violations, started.vendor.failures]).toEqual([[], [], []]);
}, 20 * 60 * 1000);
