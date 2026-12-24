/**
 * The FIFA World Cup against played data (test code, #2971 slice B): the committed 2026 set is sent
 * to a fresh site as the QA load sends it, its group stage three matchday events of the league's
 * REGULAR competition and its knockout one event of the POSTSEASON competition, the round of 32
 * seated from FIFA's published bracket, the eight best third-placed teams included. A league runs
 * the World Cup's matchday pick'em straight up on matchday 1: the member backs side 1 in every game,
 * scoring a point for each game side 1 won and nothing for a draw, as a draw pick is not offered
 * (#2016). The knockout stays unreleased: its tiers are set by odds or ranking, which neither the
 * set nor the live feed states, so its contests wait for an entered ranking and the rest of #2971.
 */
import { getContest, getEvent, getEventBracket, getPickEmLeaderboard, releaseEvent } from '@poolmaster/contract/sdk';
import { ContestStatus } from '@poolmaster/shared/domain';
import { PrismaClient } from '@prisma/client';
import { dueMomentsOf, loadCommittedSet, openFindingsLeft, playCommittedSet } from './committed-set';
import { must, SEASON_DATABASE_URL } from './harness';
import { contestFromSetup, enter, entrySlotOf, pickSlot, seasonCast } from './journey';
import { SeasonRun } from './run';

const SET = 'soccer-2026-fifa-world-cup/world-cup';
const MATCHDAY_ONE = 'fifa-world-cup-2026-matchday-1';
const MATCHDAYS = [MATCHDAY_ONE, 'fifa-world-cup-2026-matchday-2', 'fifa-world-cup-2026-matchday-3'] as const;
const KNOCKOUT = 'fifa-world-cup-2026';
/** The round of 32's first kickoff day: every document due before it is the group stage's. */
const KNOCKOUT_STARTS = '2026-06-28T00:00:00.000Z';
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

test('loads the 2026 World Cup as three group matchday events and a seated knockout event, then runs the matchday pick\'em on matchday 1, settling a point for each game side 1 won and nothing for a draw', async () => {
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
  expect(new Set(bracket.flatMap((match) => match.sides.map((side) => side.sportEventParticipantId)).filter((id) => id !== null)).size).toBe(32);

  // The three matchdays are released. The knockout is not: its tiers are set by odds or ranking, and
  // the feed states neither, so until a root admin enters an order it is refused as not ready.
  for (const externalId of MATCHDAYS) {
    const eventId = eventIdOf(externalId);
    await must(releaseEvent({ client: a, path: { eventId } }), `Release ${externalId}`);
    expect((await must(getEvent({ client: a, path: { eventId } }), `Read ${externalId}`)).event.status).toBe('SCHEDULED');
  }
  const knockoutRelease = await releaseEvent({ throwOnError: false, client: a, path: { eventId: knockoutId } });
  expect([knockoutRelease.response?.status, (knockoutRelease.error as { error?: { code?: string } } | undefined)?.error?.code]).toEqual([422, 'SPORT_EVENT_NOT_READY']);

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

  // --- The group stage is played, then the pick'em settles -----------------------------------------
  await playCommittedSet(a, committed, new Date(Date.now() - 60_000), dueMomentsOf(committed).filter((due) => due < KNOCKOUT_STARTS));
  // What is left open is the knockout's field, which nothing orders.
  expect(new Set(await openFindingsLeft(a))).toEqual(new Set(['FIELD_HAS_NO_ORDER FIFA World Cup']));
  expect((await must(getEvent({ client: a, path: { eventId: matchdayId } }), 'Read matchday 1')).event.status).toBe('COMPLETED');
  const matches = (await must(getEventBracket({ client: a, path: { eventId: matchdayId } }), 'Read matchday 1\'s games')).matches;
  const wonBySideOne = matches.filter((match) => match.sides.some((side) => side.sideNumber === 1 && side.outcome === 'WON')).length;
  const drawn = matches.filter((match) => match.sides.every((side) => side.outcome !== 'WON')).length;
  expect([matches.length, wonBySideOne, drawn]).toEqual([24, MATCHDAY_ONE_WON_BY_SIDE_ONE, MATCHDAY_ONE_DRAWN]);

  expect((await must(getContest({ client: member.client, path: { contestId: pickEm.id } }), 'Read the pick\'em')).contest.status).toBe(ContestStatus.COMPLETED);
  const board = await must(getPickEmLeaderboard({ client: member.client, path: { contestId: pickEm.id } }), 'Read the pick\'em leaderboard');
  expect(board.entries.map((entry) => entry.totalPoints)).toEqual([MATCHDAY_ONE_WON_BY_SIDE_ONE]);
  expect([started.vendor.unscripted, started.vendor.violations, started.vendor.failures]).toEqual([[], [], []]);
}, 20 * 60 * 1000);
