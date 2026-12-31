/**
 * Basketball's own postseason set-ups against played data (test code, #3290 slice H, #3291): the
 * committed NBA and WNBA playoff sets are sent to one fresh site as the QA load sends them, each
 * onto its own league, and played to their last documents. The NBA's play-in winners take the 7
 * and 8 seeds and a tiered contest scores by series won; the WNBA plays three rounds. Every
 * league's reference rows (rounds, seats, play-in links, tiers, setups) are the migrations' own.
 */
import { expectDefined } from '../support/expect-defined';
import { gamesWonOf } from '../support/game-results';
import {
  getContest, getEvent, getEventSchedule, listContestConfigTemplates, listEventParticipants, listEventRounds, releaseEvent,
  selectContestPick, submitContestEntry,
} from '@poolmaster/contract/sdk';
import { ContestFormat, ContestStatus, ContestType, Sport } from '@poolmaster/shared/domain';
import { sendDocumentSet, SendOutcome, type DocumentSet } from '@poolmaster/test-data-documents';
import { loadCommittedSet, loadedBoxScoreLines, openFindingsLeft, playCommittedSet, statedBoxScoreLines } from './committed-set';
import { must } from './harness';
import { contestFromSetup, enter, entrySlotOf, SCHEDULE_AHEAD_MS, seasonCast } from './journey';
import { ROSTER_CONTEST_TYPES, rosterJourneysOn, type RosterJourneys } from './roster-journeys';
import { SeasonRun } from './run';
import { scoreOfText } from '../support/score-text';
import { openedLineupBoard } from '../support/opened-lineups';

const LIMIT_MS = 20 * 60 * 1000;

let run: SeasonRun | undefined;
/** The NBA playoffs' roster contests. */
let nbaRosters: RosterJourneys | undefined;

beforeAll(async () => {
  run = await SeasonRun.start([], () => ({}));
}, LIMIT_MS);

afterAll(async () => {
  await run?.stop();
});

function started(): SeasonRun {
  if (run === undefined) throw new Error('The site did not start');
  return run;
}

/** The set's one event, loaded as a draft. */
async function loadedPlayoffs(folder: string): Promise<{ committed: DocumentSet; sportLeagueId: string; eventId: string }> {
  const { committed, sportLeagueId, eventIds } = await loadCommittedSet(started().admin, folder);
  expect(eventIds).toHaveLength(1);
  return { committed, sportLeagueId, eventId: eventIds[0] ?? '' };
}

/** Plays the set to its last document; each Game then holds exactly the box score lines its documents state (#2031). */
async function playedToTheEnd(committed: DocumentSet, sportLeagueId: string): Promise<void> {
  await playCommittedSet(started().admin, committed);
  expect(await openFindingsLeft(started().admin)).toEqual([]);
  expect(await loadedBoxScoreLines(sportLeagueId)).toEqual(statedBoxScoreLines(committed));
}

/** The files a second send of the set loads when nothing new is due: none. */
async function loadedAgain(committed: DocumentSet): Promise<string[]> {
  const rows = await sendDocumentSet(committed, { client: started().admin, now: () => new Date(), firstStartAfterMs: SCHEDULE_AHEAD_MS });
  return rows.filter((row) => row.outcome === SendOutcome.LOADED).map((row) => row.file);
}

test('loads the played NBA playoffs with the play-in winners seeded 7 and 8, then scores and settles an entry from the NBA\'s default tiered template by series won', async () => {
  const a = started().admin;
  const { committed, sportLeagueId, eventId } = await loadedPlayoffs('basketball-2026-nba-playoffs/nba');
  expect((await must(listEventRounds({ client: a, path: { eventId } }), 'Read the rounds')).rounds.map((round) => round.slot.slotKind)).toEqual(['ROUND_OF_16', 'QUARTERFINAL', 'SEMIFINAL', 'FINAL']);
  await must(releaseEvent({ client: a, path: { eventId } }), 'Release the playoffs');
  const event = (await must(getEvent({ client: a, path: { eventId } }), 'Read the playoffs')).event;
  expect([event.status, event.roundCount]).toEqual(['SCHEDULED', 4]);
  // Sending the same set again, with nothing new due, loads nothing.
  expect(await loadedAgain(committed)).toEqual([]);

  // --- A contest from the NBA's default template ----------------------------------------------
  const north = (await seasonCast(started(), 'nba-set')).at(0);
  const commissioner = north?.commissioner;
  const member = north?.members.at(1);
  if (north === undefined || commissioner === undefined || member === undefined) throw new Error('The cast has no league with a member');
  const templates = (await must(listContestConfigTemplates({ client: commissioner.client, query: { sportLeagueId } }), 'List the NBA\'s setups')).templates
    .filter((template) => template.contestFormat === ContestFormat.ROSTER);
  const tiered = templates.find((template) => template.isDefault && template.contestType === ContestType.TIERED);
  expect(tiered?.templateKey).toBe('nba-tiered-pick-3');
  const contest = await contestFromSetup(commissioner.client, north.leagueId, sportLeagueId, 'nba-tiered-pick-3', [eventId], 'Playoff Pool');
  expect(contest.status).toBe(ContestStatus.OPEN);
  const contestId = contest.id;

  // One team from each tier by seed (#2164): the 1 and 2 seeds, the 3 to 5 seeds, and the rest.
  const seeded = (await must(listEventParticipants({ client: a, path: { eventId } }), 'Read the field')).participants;
  const rowOf = (team: string) => {
    const row = seeded.find((each) => each.participant.name === team);
    if (row === undefined) throw new Error(`${team} is not in the field`);
    return row.id;
  };
  const lineup = ['San Antonio Spurs', 'New York Knicks', 'Minnesota Timberwolves'];
  const entryId = await enter(member, contestId);
  for (const team of lineup) {
    expect((await selectContestPick({ throwOnError: false, client: member.client, path: { contestId, entryId, sportEventParticipantId: rowOf(team) } })).response?.status).toBe(200);
  }
  expect((await submitContestEntry({ body: {}, throwOnError: false, client: member.client, path: { contestId, entryId, contestSeasonSlotId: await entrySlotOf(member.client, contestId) } })).response?.status).toBe(200);

  // A tiered, a budget and a random draw contest from the NBA's setups, settled by the same play.
  nbaRosters = await rosterJourneysOn(started(), Sport.BASKETBALL, sportLeagueId, eventId, 'NBA playoffs');

  // --- The playoffs play to the Finals ------------------------------------------------------------
  await playedToTheEnd(committed, sportLeagueId);
  expect((await must(getEvent({ client: a, path: { eventId } }), 'Read the playoffs')).event.status).toBe('COMPLETED');
  const field = (await must(listEventParticipants({ client: a, path: { eventId } }), 'Read the field')).participants;
  expect(field.filter((row) => (row.seedNumber ?? 0) >= 7).map((row) => [row.participant.name, row.seedNumber]).sort((left, right) => String(left[0]).localeCompare(String(right[0])))).toEqual([
    ['Orlando Magic', 8], ['Philadelphia 76ers', 7], ['Phoenix Suns', 8], ['Portland Trail Blazers', 7],
  ]);
  const nameOf = (rowId: string | null) => field.find((row) => row.id === rowId)?.participant.name ?? null;
  const final = (await must(getEventSchedule({ client: a, path: { eventId } }), 'Read the bracket')).matches.find((match) => match.roundNumber === 4);
  const wins = await gamesWonOf(a, expectDefined(final, 'the Finals'));
  // The set gives each Game of the series, so the Finals score is the Games won: the Knicks win four of five.
  expect(final?.sides.map((side) => [nameOf(side.sportEventParticipantId), side.outcome, wins.get(side.sideNumber) ?? 0]).sort()).toEqual([['New York Knicks', 'WON', 4], ['San Antonio Spurs', 'LOST', 1]]);

  const board = await openedLineupBoard(member.client, contestId);
  const points = Object.fromEntries(board.entries.flatMap((entry) => entry.lineup.picks).map((pick) => [pick.participantName, scoreOfText(pick.totalText)]));
  // The Knicks win every series, 1 + 2 + 4 + 8; the Spurs lose the Finals, 1 + 2 + 4; the
  // Timberwolves lose the conference semifinals, 1.
  expect(points).toEqual({
    'San Antonio Spurs': 7,
    'New York Knicks': 15,
    'Minnesota Timberwolves': 1,
  });
  expect(board.entries.map((entry) => [scoreOfText(entry.totalText), entry.displayPosition])).toEqual([[23, '1']]);
  expect((await must(getContest({ client: member.client, path: { contestId } }), 'Read the contest')).contest.status).toBe(ContestStatus.COMPLETED);
}, LIMIT_MS);

test('loads the played WNBA playoffs as three rounds named by the WNBA, Golden State beating Atlanta four Games to three in the Finals', async () => {
  const a = started().admin;
  const { committed, sportLeagueId, eventId } = await loadedPlayoffs('basketball-2026-wnba-playoffs/wnba');
  expect((await must(listEventRounds({ client: a, path: { eventId } }), 'Read the rounds')).rounds.map((round) => round.slot.slotKind)).toEqual(['QUARTERFINAL', 'SEMIFINAL', 'FINAL']);
  await must(releaseEvent({ client: a, path: { eventId } }), 'Release the playoffs');
  const event = (await must(getEvent({ client: a, path: { eventId } }), 'Read the playoffs')).event;
  expect([event.status, event.roundCount]).toEqual(['SCHEDULED', 3]);

  await playedToTheEnd(committed, sportLeagueId);
  const field = (await must(listEventParticipants({ client: a, path: { eventId } }), 'Read the field')).participants;
  const nameOf = (rowId: string | null) => field.find((row) => row.id === rowId)?.participant.name ?? null;
  const bracket = (await must(getEventSchedule({ client: a, path: { eventId } }), 'Read the bracket')).matches;
  const final = bracket.find((match) => match.roundNumber === 3);
  const wins = await gamesWonOf(a, expectDefined(final, 'the Finals'));
  // The set gives each Game, so the Finals score is the Games won.
  expect(final?.sides.map((side) => [nameOf(side.sportEventParticipantId), side.outcome, wins.get(side.sideNumber) ?? 0]).sort()).toEqual([['Atlanta Dream', 'LOST', 3], ['Golden State Valkyries', 'WON', 4]]);
  expect(bracket.every((match) => match.status === 'COMPLETED')).toBe(true);
}, LIMIT_MS);

test.each(ROSTER_CONTEST_TYPES.map((contestType) => [Sport.BASKETBALL, contestType] as const))(
  '%s, %s: a contest from the league preset enters two teams, settles when the event completes and ranks them by the sum of each one\'s best counting picks',
  async (_sport, contestType) => {
    if (nbaRosters === undefined) throw new Error('The NBA set did not play');
    await nbaRosters.expectSettled(contestType);
  },
);

test('the fake vendor was never asked for anything', () => {
  expect([started().vendor.unscripted, started().vendor.violations, started().vendor.failures]).toEqual([[], [], []]);
});
