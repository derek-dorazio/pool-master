/**
 * The FIFA World Cup against played data (test code, #2971 slice B): the committed 2026 set is sent
 * to a fresh site as the QA load sends it, its group stage three matchday events of the league's
 * REGULAR competition and its knockout one event of the POSTSEASON competition, the round of 32
 * seated from FIFA's published bracket, the eight best third-placed teams included. A league runs
 * the World Cup's matchday pick'em straight up on matchday 1: the member backs side 1 in every game,
 * scoring a point for each game side 1 won and nothing for a draw, as a draw pick is not offered
 * (#2016). The knockout releases too: the set states FIFA's ranking before the tournament, which
 * tiers its seated field. Its sweepstake is drawn from the 32 seated teams alone (#2971 slice C):
 * each entry's team scores 1 point for a Round of 32 win, doubling each round to 16 for the final.
 */
import { getContest, getContestLeaderboard, getEvent, getEventBracket, getPickEmLeaderboard, listEventRounds, releaseEvent, runContestDraw } from '@poolmaster/contract/sdk';
import { ContestStatus } from '@poolmaster/shared/domain';
import { PrismaClient } from '@prisma/client';
import { dueMomentsOf, loadCommittedSet, openFindingsLeft, playCommittedSet } from './committed-set';
import { must, SEASON_DATABASE_URL } from './harness';
import { contestFromSetup, enter, entrySlotOf, pickSlot, seasonCast } from './journey';
import { SeasonRun } from './run';
import { scoreOfText } from '../support/score-text';

const SET = 'soccer-2026-fifa-world-cup/world-cup';
const MATCHDAY_ONE = 'fifa-world-cup-2026-matchday-1';
const MATCHDAYS = [MATCHDAY_ONE, 'fifa-world-cup-2026-matchday-2', 'fifa-world-cup-2026-matchday-3'] as const;
const KNOCKOUT = 'fifa-world-cup-2026';
/** The knockout's scored rounds in play order: a win in the nth scores 2^(n-1) under Escalating; the third-place match scores nothing. */
const SCORED_ROUNDS = ['ROUND_OF_32', 'ROUND_OF_16', 'QUARTERFINAL', 'SEMIFINAL', 'FINAL'] as const;
/**
 * Of matchday 1's 24 games, those side 1 won (the away side, the team the source file lists
 * second; the home side won 12) and those drawn, as openfootball's 2026 file states them.
 */
const MATCHDAY_ONE_WON_BY_SIDE_ONE = 3;
const MATCHDAY_ONE_DRAWN = 9;

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

test('loads the 2026 World Cup as three group matchday events and a seated knockout event that releases on its stated FIFA ranking, runs the matchday pick\'em on matchday 1, settling a point for each game side 1 won and nothing for a draw, and runs the knockout sweepstake drawn from the 32 seated teams, each team scoring 1 for a Round of 32 win, doubling each round', async () => {
  const started = await SeasonRun.start([], () => ({}));
  run = started;
  const a = started.admin;
  const { committed, sportLeagueId, eventIdOf } = await loadCommittedSet(a, SET);
  const matchdayId = eventIdOf(MATCHDAY_ONE);
  const knockoutId = eventIdOf(KNOCKOUT);

  // Each event plays the slots of one competition: matchday 1 its WEEK_1 slot of the group stage,
  // the knockout its six rounds. No route names a slot's definition key, so it is read from the database.
  const prisma = new PrismaClient({ datasourceUrl: SEASON_DATABASE_URL });
  try {
    const slotsOf = async (sportEventId: string) => (await prisma.sportEventSlot.findMany({
      where: { sportEventId },
      select: { seasonSlot: { select: { definition: { select: { key: true, competition: { select: { phase: { select: { phase: true } } } } } } } } },
    })).map((slot) => [slot.seasonSlot.definition.competition.phase.phase, slot.seasonSlot.definition.key]).sort(([, left], [, right]) => left.localeCompare(right));
    expect(await slotsOf(matchdayId)).toEqual([['REGULAR', 'WEEK_1']]);
    expect(await slotsOf(knockoutId)).toEqual(['FINAL', 'QUARTERFINAL', 'ROUND_OF_16', 'ROUND_OF_32', 'SEMIFINAL', 'THIRD_PLACE'].map((key) => ['POSTSEASON', key]));
  } finally {
    await prisma.$disconnect();
  }
  // Before a ball is kicked the knockout's 32 seats are filled, each by a different team: the
  // round of 32's sides, and no later round's.
  const bracket = (await must(getEventBracket({ client: a, path: { eventId: knockoutId } }), 'Read the knockout\'s bracket')).matches;
  const seated = new Set(bracket.flatMap((match) => match.sides.map((side) => side.sportEventParticipantId)).filter((id) => id !== null));
  expect(seated.size).toBe(32);

  // The three matchdays are released, and so is the knockout: its field is tiered by the ranking the
  // set states, so it is ready.
  for (const externalId of MATCHDAYS) {
    const eventId = eventIdOf(externalId);
    await must(releaseEvent({ client: a, path: { eventId } }), `Release ${externalId}`);
    expect((await must(getEvent({ client: a, path: { eventId } }), `Read ${externalId}`)).event.status).toBe('SCHEDULED');
  }
  await must(releaseEvent({ client: a, path: { eventId: knockoutId } }), 'Release the knockout');
  expect((await must(getEvent({ client: a, path: { eventId: knockoutId } }), 'Read the knockout')).event.status).toBe('SCHEDULED');

  const north = (await seasonCast(started, 'world-cup-set')).at(0);
  const commissioner = north?.commissioner;
  const member = north?.members.at(1);
  if (north === undefined || commissioner === undefined || member === undefined) throw new Error('The cast has no league with a member');

  // --- Matchday pick'em straight up: the member backs side 1 in every game ---------------------------
  const pickEm = await contestFromSetup(commissioner.client, north.leagueId, sportLeagueId, 'world-cup-matchday-pick-em-straight-up', [matchdayId], 'Matchday 1 Pick\'em');
  expect(pickEm.status).toBe(ContestStatus.OPEN);
  const pickEmEntryId = await enter(member, pickEm.id);
  const picked = await pickSlot(member, pickEm.id, pickEmEntryId, await entrySlotOf(member.client, pickEm.id), 'AWAY', true);
  expect(picked.games).toHaveLength(24);
  expect(picked.games.every((game) => game.pick !== null)).toBe(true);

  // --- The knockout sweepstake: the draw deals each entry one of the 32 seated teams -----------------
  const sweepstake = await contestFromSetup(commissioner.client, north.leagueId, sportLeagueId, 'world-cup-random-draw-doubling', [knockoutId], 'Knockout Sweepstake');
  expect(sweepstake.status).toBe(ContestStatus.OPEN);
  await enter(commissioner, sweepstake.id);
  await enter(member, sweepstake.id);
  const dealt = await must(runContestDraw({ client: commissioner.client, path: { contestId: sweepstake.id } }), 'Run the draw');
  expect(dealt.entries.map((entry) => entry.status)).toEqual(['SUBMITTED', 'SUBMITTED']);

  // --- The tournament is played, then the pick'em settles -----------------------------------------
  // The whole played set is sent once, as the QA load sends it: no World Cup round is reseeded, so
  // nothing waits on a round before it (#3715), and one send of 112 documents stays well inside the
  // root admin's request limit, where 92 sends of the set through each due moment do not (#3227).
  await playCommittedSet(a, committed, new Date(Date.now() - 60_000), dueMomentsOf(committed).slice(-1));
  // Nothing is left open.
  expect(await openFindingsLeft(a)).toEqual([]);
  expect((await must(getEvent({ client: a, path: { eventId: matchdayId } }), 'Read matchday 1')).event.status).toBe('COMPLETED');
  const matches = (await must(getEventBracket({ client: a, path: { eventId: matchdayId } }), 'Read matchday 1\'s games')).matches;
  const wonBySideOne = matches.filter((match) => match.sides.some((side) => side.sideNumber === 1 && side.outcome === 'WON')).length;
  const drawn = matches.filter((match) => match.sides.every((side) => side.outcome !== 'WON')).length;
  expect([matches.length, wonBySideOne, drawn]).toEqual([24, MATCHDAY_ONE_WON_BY_SIDE_ONE, MATCHDAY_ONE_DRAWN]);

  expect((await must(getContest({ client: member.client, path: { contestId: pickEm.id } }), 'Read the pick\'em')).contest.status).toBe(ContestStatus.COMPLETED);
  const board = await must(getPickEmLeaderboard({ client: member.client, path: { contestId: pickEm.id } }), 'Read the pick\'em leaderboard');
  expect(board.entries.map((entry) => entry.totalPoints)).toEqual([MATCHDAY_ONE_WON_BY_SIDE_ONE]);

  // --- The knockout was played too, so the sweepstake settles ---------------------------------------
  expect((await must(getEvent({ client: a, path: { eventId: knockoutId } }), 'Read the knockout')).event.status).toBe('COMPLETED');
  const slotKindOf = new Map((await must(listEventRounds({ client: a, path: { eventId: knockoutId } }), 'Read the knockout\'s rounds')).rounds.map((round) => [round.roundNumber, round.slot.slotKind]));
  // A team's points: each win in a scored round, 1 in the Round of 32, doubling each round.
  const pointsOf = new Map<string, number>();
  for (const match of (await must(getEventBracket({ client: a, path: { eventId: knockoutId } }), 'Read the played knockout')).matches) {
    const scoredRound = SCORED_ROUNDS.findIndex((slotKind) => slotKind === slotKindOf.get(match.roundNumber));
    const winner = match.sides.find((side) => side.outcome === 'WON')?.sportEventParticipantId;
    if (scoredRound < 0 || winner === undefined || winner === null) continue;
    pointsOf.set(winner, (pointsOf.get(winner) ?? 0) + 2 ** scoredRound);
  }
  expect(Math.max(...pointsOf.values())).toBe(31);
  expect((await must(getContest({ client: member.client, path: { contestId: sweepstake.id } }), 'Read the sweepstake')).contest.status).toBe(ContestStatus.COMPLETED);
  const sweepstakeBoard = await must(getContestLeaderboard({ client: member.client, path: { contestId: sweepstake.id } }), 'Read the sweepstake leaderboard');
  expect(sweepstakeBoard.entries).toHaveLength(2);
  for (const entry of sweepstakeBoard.entries) {
    expect(entry.picks).toHaveLength(1);
    const [pick] = entry.picks;
    expect(seated.has(pick.sportEventParticipantId)).toBe(true);
    expect(scoreOfText(entry.totalScoreText)).toBe(pointsOf.get(pick.sportEventParticipantId) ?? 0);
  }
  expect([started.vendor.unscripted, started.vendor.violations, started.vendor.failures]).toEqual([[], [], []]);
}, 20 * 60 * 1000);
