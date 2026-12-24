/**
 * NCAA Men's Football's bowl games against played data (test code, #2154, #3290 slice H, #3291):
 * the committed bowls set is sent to a fresh site as the QA load sends it, its 35 bowls one event
 * on the league's BOWLS slot, a game each, released though its unseeded field fills no seed tier,
 * because no tiered or budget setup covers the bowls. A league runs the bowls' own setups on it: a
 * pick'em straight up that scores a point for each right pick, squares on one bowl game, and a
 * sweepstakes whose dealt team's bowl win scores 1 (#2225), the bowls being a slate of one-off
 * games. The league's reference rows (its BOWLS slot and the bowls' setups) are the migrations' own.
 */
import { getContest, getContestLeaderboard, getEvent, getEventBracket, getPickEmLeaderboard, listContestConfigTemplates, listEventParticipants, listEventRounds, listEventSquaresGames, releaseEvent, runContestDraw } from '@poolmaster/contract/sdk';
import { ContestStatus } from '@poolmaster/shared/domain';
import { PrismaClient } from '@prisma/client';
import { loadCommittedSet, openFindingsLeft, playCommittedSet } from './committed-set';
import { must, SEASON_DATABASE_URL } from './harness';
import { contestFromSetup, enter, entrySlotOf, pickSlot, seasonCast } from './journey';
import { SeasonRun } from './run';
import { scoreOfText } from '../support/score-text';

const SET = 'american-football-2025-ncaa-bowls/ncaamf';
const BOWLS = 'ncaaf-bowl-games-2025-26';
/** The bowls the team on side 1, the away team or the one the feed names first at a neutral site, won. */
const BOWLS_WON_BY_SIDE_ONE = 10;

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

test('releases the bowls event though its unseeded field fills none of the league\'s seed tiers, then runs the bowls\' seeded pick\'em, squares on one bowl game and a sweepstakes on it, the pick\'em settling a point for each right pick and the sweepstakes 1 for each dealt team\'s win', async () => {
  const started = await SeasonRun.start([], () => ({}));
  run = started;
  const a = started.admin;
  const { committed, sportLeagueId, eventIdOf } = await loadCommittedSet(a, SET);
  const eventId = eventIdOf(BOWLS);

  // Played in a slot of the BOWLS definition, a TOURNAMENT slot of single games. No route names a
  // slot's definition key, so the key is read from the database.
  const prisma = new PrismaClient({ datasourceUrl: SEASON_DATABASE_URL });
  try {
    const eventSlots = await prisma.sportEventSlot.findMany({ where: { sportEventId: eventId }, select: { seasonSlot: { select: { definition: { select: { key: true } } } } } });
    expect(eventSlots.map((slot) => slot.seasonSlot.definition.key)).toEqual(['BOWLS']);
  } finally {
    await prisma.$disconnect();
  }
  expect(new Set((await must(listEventRounds({ client: a, path: { eventId } }), 'Read the rounds')).rounds.map((round) => round.slot.slotKind))).toEqual(new Set(['TOURNAMENT']));

  // Released, though its unseeded field fills none of the league's seed tiers.
  await must(releaseEvent({ client: a, path: { eventId } }), 'Release the bowls');
  expect((await must(getEvent({ client: a, path: { eventId } }), 'Read the bowls')).event.status).toBe('SCHEDULED');
  const field = (await must(listEventParticipants({ client: a, path: { eventId } }), 'Read the field')).participants;
  expect(field).toHaveLength(70);

  const north = (await seasonCast(started, 'bowls-set')).at(0);
  const commissioner = north?.commissioner;
  const member = north?.members.at(1);
  if (north === undefined || commissioner === undefined || member === undefined) throw new Error('The cast has no league with a member');
  const templates = (await must(listContestConfigTemplates({ client: commissioner.client, query: { sportLeagueId } }), 'List the bowls\' setups')).templates;
  const isDefault = (key: string) => templates.find((row) => row.templateKey === key)?.isDefault;

  // --- Pick'em straight up: the member backs side 1 in every bowl -----------------------------------
  expect(isDefault('bowls-pick-em-straight-up')).toBe(true);
  const pickEm = await contestFromSetup(commissioner.client, north.leagueId, sportLeagueId, 'bowls-pick-em-straight-up', [eventId], 'Bowl Pick\'em');
  expect(pickEm.status).toBe(ContestStatus.OPEN);
  const pickEmEntryId = await enter(member, pickEm.id);
  const picked = await pickSlot(member, pickEm.id, pickEmEntryId, await entrySlotOf(member.client, pickEm.id), 'AWAY', true, 20);
  expect(picked.games.map((game) => game.matchNumber)).toEqual(Array.from({ length: 35 }, (_, index) => index + 1));
  expect(picked.games.every((game) => game.pick !== null)).toBe(true);

  // --- Squares on one bowl game ---------------------------------------------------------------------
  const { defaultSportEventRoundMatchGameId: squaresGameId } = await must(listEventSquaresGames({ client: commissioner.client, path: { eventId } }), 'List the squares games');
  if (squaresGameId === null) throw new Error('The bowls offer no squares game');
  expect((await contestFromSetup(commissioner.client, north.leagueId, sportLeagueId, 'bowls-squares', [eventId], 'Bowl Squares', { squaresGameId })).status).toBe(ContestStatus.OPEN);

  // --- A sweepstakes: the draw deals each entry one bowl team ---------------------------------------
  expect(isDefault('bowls-random-draw-straight-up')).toBe(false);
  const sweepstakes = await contestFromSetup(commissioner.client, north.leagueId, sportLeagueId, 'bowls-random-draw-straight-up', [eventId], 'Bowl Sweepstakes');
  expect(sweepstakes.status).toBe(ContestStatus.OPEN);
  await enter(commissioner, sweepstakes.id);
  await enter(member, sweepstakes.id);
  const drawn = await must(runContestDraw({ client: commissioner.client, path: { contestId: sweepstakes.id } }), 'Run the draw');
  expect(drawn.entries.map((entry) => entry.status)).toEqual(['SUBMITTED', 'SUBMITTED']);

  // --- Every bowl kicks off and is played, then the contests settle ---------------------------------
  await playCommittedSet(a, committed, new Date(Date.now() - 60_000));
  expect(await openFindingsLeft(a)).toEqual([]);
  expect((await must(getEvent({ client: a, path: { eventId } }), 'Read the bowls')).event.status).toBe('COMPLETED');
  const matches = (await must(getEventBracket({ client: a, path: { eventId } }), 'Read the bowls\' games')).matches;
  const winners = new Set(matches.flatMap((match) => match.sides.filter((side) => side.outcome === 'WON').map((side) => side.sportEventParticipantId)));
  expect(matches.filter((match) => match.sides.some((side) => side.sideNumber === 1 && side.outcome === 'WON'))).toHaveLength(BOWLS_WON_BY_SIDE_ONE);

  expect((await must(getContest({ client: member.client, path: { contestId: pickEm.id } }), 'Read the pick\'em')).contest.status).toBe(ContestStatus.COMPLETED);
  const pickEmBoard = await must(getPickEmLeaderboard({ client: member.client, path: { contestId: pickEm.id } }), 'Read the pick\'em leaderboard');
  expect(pickEmBoard.entries.map((entry) => entry.totalPoints)).toEqual([BOWLS_WON_BY_SIDE_ONE]);

  // Each dealt team scores 1 for its bowl win, and 0 for a loss.
  expect((await must(getContest({ client: member.client, path: { contestId: sweepstakes.id } }), 'Read the sweepstakes')).contest.status).toBe(ContestStatus.COMPLETED);
  const sweepstakesBoard = await must(getContestLeaderboard({ client: member.client, path: { contestId: sweepstakes.id } }), 'Read the sweepstakes leaderboard');
  expect(sweepstakesBoard.entries).toHaveLength(2);
  for (const entry of sweepstakesBoard.entries) {
    expect(entry.picks).toHaveLength(1);
    expect(scoreOfText(entry.totalScoreText)).toBe(entry.picks.every((pick) => winners.has(pick.sportEventParticipantId)) ? 1 : 0);
  }
  expect([started.vendor.unscripted, started.vendor.violations, started.vendor.failures]).toEqual([[], [], []]);
}, 20 * 60 * 1000);
