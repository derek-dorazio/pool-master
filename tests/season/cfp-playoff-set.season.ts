/**
 * The College Football Playoff's own set-up against a played playoff (test code, #3290 slice H,
 * #3291): the committed playoff set is sent to a fresh site as the QA load sends it, a league runs
 * a contest from the league's default tiered setup and a member picks a team from each seed tier,
 * and the set is then played to its last document. The league's reference rows (its four rounds,
 * the top four seeds' byes, its seed-range tiers and contest setups) are the migrations' own.
 */
import { expectDefined } from '../support/expect-defined';
import { gameResultOf } from '../support/game-results';
import { PrismaClient } from '@prisma/client';
import {
  getContest, getEvent, getEventSchedule, listContestConfigTemplates, listEventParticipants, listEventRounds, releaseEvent, selectContestPick, submitContestEntry,
} from '@poolmaster/contract/sdk';
import { ContestFormat, ContestStatus, ContestType } from '@poolmaster/shared/domain';
import { sendDocumentSet, SendOutcome } from '@poolmaster/test-data-documents';
import { loadCommittedSet, openFindingsLeft, playCommittedSet } from './committed-set';
import { must, SEASON_DATABASE_URL } from './harness';
import { contestFromSetup, enter, entrySlotOf, SCHEDULE_AHEAD_MS, seasonCast } from './journey';
import { SeasonRun } from './run';
import { scoreOfText } from '../support/score-text';
import { openedLineupBoard } from '../support/opened-lineups';

const SET = 'american-football-2025-cfp/ncaamf';
const PLAYOFF = 'cfp-2025-26';

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

test('loads the played 2025-26 playoff on three tiers by seed, 1-4, 5-8 and 9-12, with the top four seeds on byes, then scores and settles an entry from the default pick-3 tiered template by games won', async () => {
  const started = await SeasonRun.start([], () => ({}));
  run = started;
  const a = started.admin;
  const { committed, sportLeagueId, eventIdOf } = await loadCommittedSet(a, SET);
  const eventId = eventIdOf(PLAYOFF);

  // Each round is played in its CFP slot, the National Championship the FINAL.
  expect((await must(listEventRounds({ client: a, path: { eventId } }), 'Read the rounds')).rounds.map((round) => round.slot.slotKind)).toEqual(['ROUND_OF_16', 'QUARTERFINAL', 'SEMIFINAL', 'FINAL']);
  await must(releaseEvent({ client: a, path: { eventId } }), 'Release the playoff');
  const event = (await must(getEvent({ client: a, path: { eventId } }), 'Read the playoff')).event;
  expect([event.status, event.roundCount]).toEqual(['SCHEDULED', 4]);

  // The league's seed-range tiers (#2164): four seeds in each, by seed and not by odds. No route
  // counts a tier's teams, so they are read from the run's own database.
  const prisma = new PrismaClient({ datasourceUrl: SEASON_DATABASE_URL });
  try {
    const tiers = await prisma.sportEventSlotTier.findMany({
      // The field's tiers, which a team roster picks from; the event also holds its players' tier sets.
      where: { slot: { sportEventId: eventId }, setKind: 'FIELD' },
      orderBy: { tierNumber: 'asc' },
      select: { tierNumber: true, _count: { select: { valuations: true } } },
    });
    expect(tiers.map((tier) => [tier.tierNumber, tier._count.valuations])).toEqual([[1, 4], [2, 4], [3, 4]]);
  } finally {
    await prisma.$disconnect();
  }

  const field = (await must(listEventParticipants({ client: a, path: { eventId } }), 'Read the field')).participants;
  const rowOf = (team: string) => {
    const row = field.find((each) => each.participant.name === team);
    if (row === undefined) throw new Error(`${team} is not in the field`);
    return row.id;
  };
  const nameOf = (rowId: string | null) => field.find((row) => row.id === rowId)?.participant.name ?? null;
  const bracketOf = async () => (await must(getEventSchedule({ client: a, path: { eventId } }), 'Read the bracket')).matches;
  // Each top-four seed waits in a quarterfinal for a first-round winner.
  expect((await bracketOf()).filter((match) => match.roundNumber === 2).map((match) => match.sides.map((side) => nameOf(side.sportEventParticipantId)).filter((name) => name !== null)))
    .toEqual([['Indiana Hoosiers'], ['Texas Tech Red Raiders'], ['Georgia Bulldogs'], ['Ohio State Buckeyes']]);

  // Sending the same set again, with nothing new due, loads nothing.
  const again = await sendDocumentSet(committed, { client: a, now: () => new Date(), firstStartAfterMs: SCHEDULE_AHEAD_MS });
  expect(again.filter((row) => row.outcome === SendOutcome.LOADED).map((row) => row.file)).toEqual([]);

  // --- A contest from the league's default template ---------------------------------------------
  const north = (await seasonCast(started, 'cfp-set')).at(0);
  const commissioner = north?.commissioner;
  const member = north?.members.at(1);
  if (north === undefined || commissioner === undefined || member === undefined) throw new Error('The cast has no league with a member');
  const templates = (await must(listContestConfigTemplates({ client: commissioner.client, query: { sportLeagueId } }), 'List the league\'s setups')).templates
    .filter((template) => template.contestFormat === ContestFormat.ROSTER);
  const tiered = templates.find((template) => template.isDefault && template.contestType === ContestType.TIERED);
  expect(tiered?.templateKey).toBe('cfp-tiered-pick-3');

  const contest = await contestFromSetup(commissioner.client, north.leagueId, sportLeagueId, 'cfp-tiered-pick-3', [eventId], 'Playoff Pool');
  expect(contest.status).toBe(ContestStatus.OPEN);
  const contestId = contest.id;

  // One team from each tier. Texas Tech, the 4 seed, is in the first tier; Oregon, the 5 seed, in the second.
  const lineup = ['Texas Tech Red Raiders', 'Oregon Ducks', 'Miami Hurricanes'];
  const entryId = await enter(member, contestId);
  for (const team of lineup) {
    expect((await selectContestPick({ throwOnError: false, client: member.client, path: { contestId, entryId, sportEventParticipantId: rowOf(team) } })).response?.status).toBe(200);
  }
  expect((await submitContestEntry({ body: {}, throwOnError: false, client: member.client, path: { contestId, entryId, contestSeasonSlotId: await entrySlotOf(member.client, contestId) } })).response?.status).toBe(200);

  // --- The playoff plays to the National Championship ---------------------------------------------
  await playCommittedSet(a, committed);
  // Every game's scores document states its quarters as ESPN's scoreboard does (#3790), so no finding is left open.
  expect(await openFindingsLeft(a)).toEqual([]);
  expect((await must(getEvent({ client: a, path: { eventId } }), 'Read the playoff')).event.status).toBe('COMPLETED');
  const final = (await bracketOf()).find((match) => match.roundNumber === 4);
  const { sideResults } = await gameResultOf(a, eventId, expectDefined(final?.games[0], 'the title game').id);
  const scoreOf = (sideNumber: number) => sideResults.find((side) => side.sideNumber === sideNumber)?.score;
  expect(final?.sides.map((side) => [nameOf(side.sportEventParticipantId), side.outcome, scoreOf(side.sideNumber)]).sort()).toEqual([['Indiana Hoosiers', 'WON', 27], ['Miami Hurricanes', 'LOST', 21]]);

  const board = await openedLineupBoard(member.client, contestId);
  const points = Object.fromEntries(board.entries.flatMap((entry) => entry.lineup.picks).map((pick) => [pick.participantName, scoreOfText(pick.totalText)]));
  // Texas Tech's bye counts as a win, 1, and it loses its quarterfinal; Oregon wins two before
  // losing its semifinal, 1 + 2; Miami loses the final, 1 + 2 + 4.
  expect(points).toEqual({
    'Texas Tech Red Raiders': 1,
    'Oregon Ducks': 3,
    'Miami Hurricanes': 7,
  });
  expect(board.entries.map((entry) => [scoreOfText(entry.totalText), entry.displayPosition])).toEqual([[11, '1']]);
  expect((await must(getContest({ client: member.client, path: { contestId } }), 'Read the contest')).contest.status).toBe(ContestStatus.COMPLETED);
  expect([started.vendor.unscripted, started.vendor.violations, started.vendor.failures]).toEqual([[], [], []]);
}, 20 * 60 * 1000);
