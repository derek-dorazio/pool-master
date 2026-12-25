/**
 * NCAA Men's Football's regular-season week 6 of 2025 against played data (test code, #2165): the
 * committed week 6 set is sent to a fresh site as the QA load sends it, its 51 FBS games one event
 * on the league's WEEK_6 slot, with the AP Top 25 published before the week as its EVENTS
 * document's poll. The events sync stores the poll, so the week's ranked pick'em, straight up over
 * the poll's top 25, offers only the 15 games a ranked team plays in (17 ranked teams play, two of
 * the games between two of them, and 8 have a bye). A member backs the away team in every one; the
 * week is played, and the pick'em settles a point for each away win. The league's reference rows
 * (its week slots and the ranked setup) are the migrations' own.
 */
import { getContest, getPickEmLeaderboard, getEvent, releaseEvent } from '@poolmaster/contract/sdk';
import { ContestStatus } from '@poolmaster/shared/domain';
import { loadCommittedSet, openFindingsLeft, playCommittedSet } from './committed-set';
import { must } from './harness';
import { contestFromSetup, enter, entrySlotOf, pickSlot, seasonCast } from './journey';
import { SeasonRun } from './run';

const SET = 'american-football-2025-ncaaf-week-6/ncaamf';
const WEEK_6 = 'ncaaf-2025-week-6';
/** The week's games a team of the poll's top 25 plays in. */
const RANKED_GAMES = 15;
/** Of those, the games the away team won. */
const RANKED_GAMES_WON_AWAY = 4;

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

test('stores week 6\'s AP poll from the set\'s EVENTS document, so the week\'s ranked pick\'em offers only the 15 games a ranked team plays in, and settles a point for each away win once the week is played', async () => {
  const started = await SeasonRun.start([], () => ({}));
  run = started;
  const a = started.admin;
  const { committed, sportLeagueId, eventIdOf } = await loadCommittedSet(a, SET);
  const eventId = eventIdOf(WEEK_6);
  await must(releaseEvent({ client: a, path: { eventId } }), 'Release week 6');
  expect((await must(getEvent({ client: a, path: { eventId } }), 'Read week 6')).event.status).toBe('SCHEDULED');

  const north = (await seasonCast(started, 'week-6-set')).at(0);
  const commissioner = north?.commissioner;
  const member = north?.members.at(1);
  if (north === undefined || commissioner === undefined || member === undefined) throw new Error('The cast has no league with a member');

  const pickEm = await contestFromSetup(commissioner.client, north.leagueId, sportLeagueId, 'ncaamf-pick-em-straight-up', [eventId], 'Week 6 Top 25 Pick\'em');
  expect(pickEm.status).toBe(ContestStatus.OPEN);
  const entryId = await enter(member, pickEm.id);
  const picked = await pickSlot(member, pickEm.id, entryId, await entrySlotOf(member.client, pickEm.id), 'AWAY', true, 20);
  expect(picked.games.filter((game) => game.inSlate)).toHaveLength(RANKED_GAMES);
  expect(picked.games.filter((game) => game.inSlate).every((game) => game.pick !== null)).toBe(true);
  expect(picked.games.filter((game) => !game.inSlate).every((game) => game.pick === null)).toBe(true);

  await playCommittedSet(a, committed);
  // The feed ranks no team on a week's field, so the field has no order: the one finding a played week leaves (as college-football-weeks.season.ts).
  expect(await openFindingsLeft(a)).toEqual(['FIELD_HAS_NO_ORDER NCAA Men\'s Football']);
  expect((await must(getEvent({ client: a, path: { eventId } }), 'Read week 6')).event.status).toBe('COMPLETED');
  expect((await must(getContest({ client: member.client, path: { contestId: pickEm.id } }), 'Read the pick\'em')).contest.status).toBe(ContestStatus.COMPLETED);
  const board = await must(getPickEmLeaderboard({ client: member.client, path: { contestId: pickEm.id } }), 'Read the pick\'em leaderboard');
  expect(board.entries.map((entry) => entry.totalPoints)).toEqual([RANKED_GAMES_WON_AWAY]);
  expect([started.vendor.unscripted, started.vendor.violations, started.vendor.failures]).toEqual([[], [], []]);
}, 20 * 60 * 1000);
