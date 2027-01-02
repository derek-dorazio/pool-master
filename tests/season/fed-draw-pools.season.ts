/**
 * Playoff pools on a fed draw whose later rounds have entrants of their own (test code, #3837): the
 * committed UEFA Champions League set is sent to a fresh site as the QA load sends it. Its league
 * phase's top eight enter at the Round of 16, so before play they are in the field and on no match:
 * a fed draw states a round's places only once the feed sends its games. The event releases before
 * its first round all the same, as a fed draw's field is the feed's statement of who is in it, and a
 * team with no game yet is in until it loses.
 *
 * A knockout survivor pool, created before play, covering the Round of 16 to the final and picked a
 * round at a time:
 * - Dana picks Barcelona (an entrant, in its first game) and Bayern Munich, both winners: still in.
 * - Eli picks Manchester City (an entrant), who lose to Real Madrid: out in week 1.
 * - Fran picks Real Madrid, then Liverpool (an entrant), who lose their quarterfinal: out in week 2.
 * - Dana is the one left then, so the pool ends with the quarterfinals and she wins it (#4625); it
 *   lists no round after, and the semifinals and the final change nothing in it.
 *
 * A sweepstakes dealt from the whole field before play, entrants included: a dealt team scores for
 * each round it wins, an entrant from its first Game.
 */
import { teamHolder } from '../support/pick-holders';
import { openedSurvivorBoard } from '../support/opened-weekly-boards';
import { getContest, getEvent, getEventSchedule, getGamePicks, getSelectionState, listEventParticipants, releaseEvent, runContestDraw, saveGamePicks, submitGamePicks } from '@poolmaster/contract/sdk';
import { ContestEntryStatus, ContestStatus, SurvivorWeekOutcome } from '@poolmaster/shared/domain';
import type { PlayStep } from '@poolmaster/test-data-documents';
import { weekPlaceOf } from '../functional/survivor-week-place';
import { dueMomentsOf, loadCommittedSet, openFindingsLeft, playCommittedSet } from './committed-set';
import { must } from './harness';
import { awaitContestStatus, contestFromSetup, coveredSlots, enter, joinCastLeague, seasonCast, type Member } from './journey';
import { SeasonRun } from './run';
import { openedLineupBoard } from '../support/opened-lineups';
import { scoreOfText } from '../support/score-text';

const SET = 'soccer-2026-uefa-champions-league/ucl';
const KNOCKOUT = 'uefa-champions-league-2025-26';
/** The day after each round's last game, as the set dates them: its documents are due before it. */
const ROUND_PLAYED_BY = ['2026-02-26', '2026-03-19', '2026-04-16', '2026-05-07', '2026-05-31'];
/** The league phase's top eight, who enter at the Round of 16. */
const ENTRANTS = ['Arsenal', 'Barcelona', 'Bayern Munich', 'Chelsea', 'Liverpool', 'Manchester City', 'Sporting CP', 'Tottenham Hotspur'];

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

test('releases a fed draw before its first round though the teams that enter a later round are on no match yet, then runs a survivor pool picked a round at a time, over once one entry is left, and a sweepstakes dealt from the whole field, a later entrant counting as in until it loses', async () => {
  const started = await SeasonRun.start([], () => ({}));
  run = started;
  const a = started.admin;

  // --- The knockout, released before play with its entrants on no match ---------------------------
  const { committed, sportLeagueId, eventIdOf } = await loadCommittedSet(a, SET);
  const eventId = eventIdOf(KNOCKOUT);
  const bracketNow = async () => (await must(getEventSchedule({ client: a, path: { eventId } }), 'Read the bracket')).matches;
  const field = (await must(listEventParticipants({ client: a, path: { eventId } }), 'Read the field')).participants;
  expect(field).toHaveLength(24);
  const rowOf = (team: string) => {
    const row = field.find((each) => each.participant.name === team);
    if (row === undefined) throw new Error(`${team} is not in the field`);
    return row.id;
  };
  const onNoMatch = (matches: Awaited<ReturnType<typeof bracketNow>>) => field
    .filter((row) => !matches.some((match) => match.sides.some((side) => side.sportEventParticipantId === row.id)))
    .map((row) => row.participant.name).sort();
  expect(onNoMatch(await bracketNow())).toEqual(ENTRANTS);
  await must(releaseEvent({ client: a, path: { eventId } }), 'Release the knockout before its play-off round');

  /** A pick of the team in its game of `roundNumber`, as the bracket now stands. */
  const pickOf = async (roundNumber: number, team: string) => {
    const row = rowOf(team);
    const game = (await bracketNow()).find((match) => match.roundNumber === roundNumber && match.sides.some((side) => side.sportEventParticipantId === row));
    if (game === undefined) throw new Error(`${team} has no round ${String(roundNumber)} game`);
    return { sportEventRoundMatchId: game.id, holder: teamHolder(row) };
  };
  const moments = dueMomentsOf(committed);
  /** The steps the rounds before played: an earlier round's games keep their starts (#3755). */
  let played: PlayStep[] = [];
  const playRound = async (roundNumber: number) => {
    const from = ROUND_PLAYED_BY[roundNumber - 2] ?? '';
    played = await playCommittedSet(a, committed, moments.filter((due) => due > from && due < (ROUND_PLAYED_BY[roundNumber - 1] ?? '')), played);
  };

  // --- A survivor pool and a sweepstakes, made before play ----------------------------------------
  const north = (await seasonCast(started, 'fed-draw-pools')).at(0);
  if (north === undefined) throw new Error('The cast has no league');
  const [dana, eli, fran] = north.members;
  const players = { dana, eli, fran };
  const survivor = await contestFromSetup(north.commissioner.client, north.leagueId, sportLeagueId, 'champions-league-knockout-survivor', [eventId], 'Knockout Survivor');
  expect(survivor.status).toBe(ContestStatus.OPEN);
  const entries = {} as Record<keyof typeof players, string>;
  for (const [name, player] of Object.entries(players) as Array<[keyof typeof players, Member]>) entries[name] = await enter(player, survivor.id);
  const covered = await coveredSlots(north.commissioner.client, survivor.id);
  const coveredSlotIds = covered.map((slot) => slot.contestSeasonSlotId);
  const path = (name: keyof typeof players, week: number) => ({ contestId: survivor.id, entryId: entries[name], contestSeasonSlotId: covered[week - 1]?.entrySlotId ?? '' });
  /** A week's pick saved and submitted: the pool covers the Round of 16 on, so week 1 is the knockout's round 2. */
  const pickRound = async (name: keyof typeof players, week: number, team: string) => {
    expect((await saveGamePicks({ throwOnError: false, client: players[name].client, path: path(name, week), body: { picks: [await pickOf(week + 1, team)] } })).error).toBeUndefined();
    expect((await must(submitGamePicks({ body: {}, client: players[name].client, path: path(name, week) }), `${name} submits`)).status).toBe(ContestEntryStatus.SUBMITTED);
  };
  const board = async () => {
    const leaderboard = await openedSurvivorBoard(eli.client, survivor.id);
    return {
      weeks: leaderboard.weeks.map((week) => coveredSlotIds.indexOf(week.contestSeasonSlotId) + 1),
      entries: Object.fromEntries(leaderboard.entries.map((entry) => [entry.id, [
        entry.displayPosition, entry.alive, weekPlaceOf(leaderboard, entry.eliminatedInSlotId), entry.totalText, entry.weeks.map((week) => week.outcome),
      ]])),
    };
  };

  const sweepstakes = await contestFromSetup(north.commissioner.client, north.leagueId, sportLeagueId, 'champions-league-random-draw-straight-up', [eventId], 'Knockout Sweepstakes');
  for (const member of north.members) await enter(member, sweepstakes.id);
  for (const key of ['gus', 'hal', 'ivy']) await enter(await joinCastLeague(started, north, key), sweepstakes.id);
  // The draw deals from the whole field, entrants included: every team is available in the room.
  const room = await must(getSelectionState({ client: north.commissioner.client, path: { contestId: sweepstakes.id } }), 'Read the sweepstakes room');
  expect((room.selectionGroups ?? []).flatMap((group) => group.participants).filter((participant) => participant.isAvailable).map((participant) => participant.sportEventParticipantId).sort())
    .toEqual(field.map((row) => row.id).sort());
  const drawn = await must(runContestDraw({ client: north.commissioner.client, path: { contestId: sweepstakes.id } }), 'Run the draw');
  expect(drawn.entries.every((entry) => entry.status === 'SUBMITTED')).toBe(true);
  const dealtBoard = await openedLineupBoard(eli.client, sweepstakes.id);
  const dealt = dealtBoard.entries.flatMap((entry) => entry.lineup.picks.map((pick) => pick.sportEventParticipantId));
  expect(new Set(dealt).size).toBe(dealt.length);
  expect(dealt.every((id) => field.some((row) => row.id === id))).toBe(true);

  // --- The play-off round, which the survivor pool does not cover ---------------------------------
  // Before it, an entrant's Round of 16 game is not known: it has nothing to pick yet.
  expect(onNoMatch(await bracketNow())).toEqual(ENTRANTS);
  await playRound(1);
  expect((await must(getEvent({ client: a, path: { eventId } }), 'Read the knockout')).event.status).toBe('IN_PROGRESS');
  // The entrants were in all along: the play-off winners are drawn against them.
  expect(onNoMatch(await bracketNow()).filter((team) => ENTRANTS.includes(team))).toEqual([]);

  // --- The Round of 16, where the entrants play their first game, to the final --------------------
  await pickRound('dana', 1, 'Barcelona');
  await pickRound('eli', 1, 'Manchester City');
  await pickRound('fran', 1, 'Real Madrid');
  await playRound(2);
  expect((await board()).entries[entries.eli]).toEqual(['3', false, 1, '0', [SurvivorWeekOutcome.ELIMINATED, null, null, null]]);
  await pickRound('dana', 2, 'Bayern Munich');
  await pickRound('fran', 2, 'Liverpool');
  await playRound(3);
  await awaitContestStatus(eli.client, survivor.id, ContestStatus.COMPLETED);
  const ended = await board();
  const notPlayed = await getGamePicks({ throwOnError: false, client: dana.client, path: path('dana', 3) });
  expect((notPlayed.error as { error?: { code?: string } } | undefined)?.error?.code).toBe('CONTEST_SLOT_NOT_IN_CONTEST');
  await playRound(4);
  await playRound(5);
  expect((await must(getEvent({ client: a, path: { eventId } }), 'Read the knockout')).event.status).toBe('COMPLETED');

  const { SURVIVED: S, ELIMINATED: E } = SurvivorWeekOutcome;
  expect((await must(getContest({ client: eli.client, path: { contestId: survivor.id } }), 'Read the survivor pool')).contest.status).toBe(ContestStatus.COMPLETED);
  expect(ended).toEqual({
    weeks: [1, 2],
    entries: {
      [entries.dana]: ['1', true, null, '2', [S, S]],
      [entries.fran]: ['2', false, 2, '1', [S, E]],
      [entries.eli]: ['3', false, 1, '0', [E, null]],
    },
  });
  expect(await board()).toEqual(ended);
  expect(await coveredSlots(eli.client, survivor.id)).toHaveLength(2);

  // --- The sweepstakes: a dealt team scores each round it won, an entrant from its first Game -----
  expect((await must(getContest({ client: eli.client, path: { contestId: sweepstakes.id } }), 'Read the sweepstakes')).contest.status).toBe(ContestStatus.COMPLETED);
  const matches = await bracketNow();
  const winsOf = (id: string) => matches.filter((match) => match.sides.some((side) => side.sportEventParticipantId === id && side.outcome === 'WON')).length;
  const settled = await openedLineupBoard(eli.client, sweepstakes.id);
  const entrantIds = new Set(ENTRANTS.map(rowOf));
  const picks = settled.entries.flatMap((entry) => entry.lineup.picks);
  expect(picks).toHaveLength(6);
  for (const pick of picks) {
    const { knockout } = pick;
    if (knockout === null) throw new Error('A dealt team has no knockout line.');
    const entrant = entrantIds.has(pick.sportEventParticipantId);
    // A team that entered in the second round is credited the play-off round it skipped (a bye), then scores from its first Game on.
    expect([knockout.wins, scoreOfText(pick.totalText)]).toEqual([winsOf(pick.sportEventParticipantId) + (entrant ? 1 : 0), winsOf(pick.sportEventParticipantId) + (entrant ? 1 : 0)]);
    expect(knockout.games[0]?.roundNumber).toBe(entrant ? 2 : 1);
    const lost = knockout.games.find((game) => game.outcome === 'LOST');
    expect([knockout.standing === 'OUT', knockout.outInRoundNumber]).toEqual(lost === undefined ? [false, null] : [true, lost.roundNumber]);
  }
  expect(await openFindingsLeft(a)).toEqual([]);
  expect([started.vendor.unscripted, started.vendor.violations, started.vendor.failures]).toEqual([[], [], []]);
}, 20 * 60 * 1000);
