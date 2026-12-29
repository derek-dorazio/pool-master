import { ContestEntryStatus, RosterPickResult, SurvivorWeekCause, SurvivorWeekOutcome, type SeasonSlotPoll } from '@poolmaster/shared/domain';
import type {
  ContestEntryEventPick,
  ContestEntrySeasonPrediction,
  ContestEntrySlotStandingResult,
  ContestEntryWithSquad,
} from '@poolmaster/shared/db';
import { batchedLeaderboardDeps } from '../../../packages/core-api/src/modules/contests/batched-leaderboard-reads';
import { buildContest, buildContestConfiguration, buildParticipant, buildSportEvent } from '../../factories';
import { fieldReads } from '../../support/field-reads';
import { InMemoryContestWorld } from '../../support/in-memory-contest-world';

// The leaderboard reads of a fan-out over many contests (#1315): reads asked for together are made
// as one read of the port, and each asker gets exactly what the port's own read would give it.

const T = new Date('2026-09-13T17:00:00.000Z');

function entry(id: string, contestId: string, slots: ContestEntryWithSquad['slots']): ContestEntryWithSquad {
  return { id, contestId, squadId: `squad-${id}`, squadName: `Squad ${id}`, entryNumber: 1, name: `Entry ${id}`, slots, createdAt: T, updatedAt: T };
}

function pick(id: string, entryId: string, sportEventId: string): ContestEntryEventPick {
  return { id, entryId, sportEventId, sportEventParticipantId: `sep-${id}`, isAutoPicked: false, pickedAt: T, createdAt: T, updatedAt: T };
}

function prediction(id: string, contestEntryId: string, sportEventId: string): ContestEntrySeasonPrediction {
  return {
    id, contestEntryId, sportEventId, seasonSlotId: `season-${sportEventId}`, sportEventRoundMatchId: `match-${id}`, sportEventParticipantId: `sep-${id}`, participantId: null,
    fedSeasonSeatId: null, confidence: null, pickedAt: T, void: null, settled: null, createdAt: T, updatedAt: T,
  };
}

const STANDING: ContestEntrySlotStandingResult = {
  id: 'standing-1', contestId: 'c2', contestEntryId: 'e3', contestSeasonSlotId: 'week-2', position: 1, displayPosition: '1',
  scoredPickCount: 1, totalScore: 3, asOf: T, settledAt: T, correctPickCount: null,
};

function ports() {
  const world = new InMemoryContestWorld();
  const contests = [buildContest({ id: 'c1' }), buildContest({ id: 'c2' })];
  const entries = [
    entry('e1', 'c1', [{ contestSeasonSlotId: 'week-1', status: ContestEntryStatus.SUBMITTED }]),
    entry('e2', 'c1', [{ contestSeasonSlotId: 'week-1', status: ContestEntryStatus.DRAFT }]),
    entry('e3', 'c2', []),
  ];
  const picks = [pick('p1', 'e1', 'week-1'), pick('p2', 'e3', 'week-2')];
  const predictions = [prediction('g1', 'e1', 'week-1'), prediction('g2', 'e3', 'week-2')];
  const batchedFields = fieldReads(async () => []);
  const reads = {
    contests: { ...world.contestRepo(), findWithDrawByIds: jest.fn(async (ids: readonly string[]) => contests.filter((row) => ids.includes(row.id))) },
    configurations: {
      ...world.configurationRepo(),
      findScoringSetupByContests: jest.fn(async (ids: readonly string[]) => new Map(ids.filter((id) => id === 'c1').map((contestId) => [contestId, buildContestConfiguration({ contestId })]))),
      findRosterScoringByContests: jest.fn(async (ids: readonly string[]) => new Map(ids.filter((id) => id === 'c1').map((contestId) => [contestId, buildContestConfiguration({ contestId })]))),
      findBracketScoringByContests: jest.fn(async (ids: readonly string[]) => new Map(ids.filter((id) => id === 'c1').map((contestId) => [contestId, buildContestConfiguration({ contestId })]))),
      findRulesByContests: jest.fn(async (ids: readonly string[]) => new Map(ids.filter((id) => id === 'c1').map((contestId) => [contestId, buildContestConfiguration({ contestId }).rules]))),
    },
    slotStandings: { ...world.slotStandingRepo(), findByContests: jest.fn(async (_ids: readonly string[]) => [STANDING]),
      findSettledGameSlots: jest.fn(async (ids: readonly string[]) => ids.map((contestId) => ({ contestId, contestSeasonSlotId: `slot-${contestId}`, tiebreakerActual: null, countedGameCount: 3 }))),
      findSettledSurvivorWeeks: jest.fn(async (ids: readonly string[]) => ids.map((contestEntryId) => ({ contestEntryId, contestSeasonSlotId: 'week-1', outcome: SurvivorWeekOutcome.SURVIVED, cause: SurvivorWeekCause.PICK }))),
      findSettledPicks: jest.fn(async (ids: readonly string[]) => ids.map((contestSeasonSlotId) => ({ contestSeasonSlotId, pickId: `event-pick-${contestSeasonSlotId}`, result: RosterPickResult.COUNTED, scoredValue: 1 }))),
      findSettledSeasonTeamPicks: jest.fn(async (ids: readonly string[]) => ids.map((contestSeasonSlotId) => ({ contestSeasonSlotId, pickId: `season-pick-${contestSeasonSlotId}`, result: RosterPickResult.COUNTED, scoredValue: 1 }))),
    },
    entries: { ...world.entryRepo(), findByContestsWithSquad: jest.fn(async (ids: readonly string[]) => entries.filter((row) => ids.includes(row.contestId))),
      findSubmittedByContestsWithSquad: jest.fn(async (ids: readonly string[]) => entries.filter((row) => ids.includes(row.contestId) && row.slots.some((slot) => slot.status === ContestEntryStatus.SUBMITTED))) },
    picks: { ...world.pickRepo(), findByEntriesAndEvents: jest.fn(async (_entryIds: readonly string[], _eventIds: readonly string[]) => picks) },
    sportEvents: { ...world.sportEventRepo(), findContestEvents: jest.fn(async (ids: readonly string[]) => ids.map((id) => buildSportEvent({ id }))) },
    predictions: { findByEntriesAndEvent: async () => [], findByEntriesAndEvents: jest.fn(async (_entryIds: readonly string[], _eventIds: readonly string[]) => predictions),
      findInSeasonSlots: jest.fn(async (_entryIds: readonly string[], _slotIds: readonly string[]) => predictions),
    },
    polls: { findForEvents: jest.fn(async (ids: readonly string[]): Promise<SeasonSlotPoll[]> => ids.map((id) => ({ seasonSlotId: `season-${id}`, setAt: T, ranks: new Map([[`team-of-${id}`, 1]]) }))) },
    participants: { findByIds: jest.fn(async (ids: readonly string[]) => ids.map((id) => buildParticipant({ id }))) },
    eventField: { ...fieldReads(async () => []), batchedForLeaderboards: () => batchedFields },
  };
  return { reads, batchedFields, deps: batchedLeaderboardDeps(world.contestServiceDeps(reads)) };
}

describe('batchedLeaderboardDeps', () => {
  it('reads the polls that several ranked pick\'em boards ask for together once, each board finding its own week\'s poll in the answer (#4166)', async () => {
    const { reads, deps } = ports();

    const [one, other] = await Promise.all([deps.polls.findForEvents(['week-1']), deps.polls.findForEvents(['week-1', 'week-2'])]);

    expect(reads.polls.findForEvents.mock.calls).toEqual([[['week-1', 'week-2']]]);
    expect(one.find((poll) => poll.seasonSlotId === 'season-week-1')?.ranks).toEqual(new Map([['team-of-week-1', 1]]));
    expect(other.map((poll) => poll.seasonSlotId)).toEqual(['season-week-1', 'season-week-2']);
  });

  it('reads the contests, scoring setups, rules and standings asked for together once each, and answers a contest, scoring setup or rules not found with null', async () => {
    const { reads, deps } = ports();

    const [one, missing, setupOne, setupNone, rulesOne, rulesNone, standings] = await Promise.all([
      deps.contests.findWithDrawById('c1'),
      deps.contests.findWithDrawById('gone'),
      deps.configurations.findScoringSetupByContest('c1'),
      deps.configurations.findScoringSetupByContest('c2'),
      deps.configurations.findRulesByContest('c1'),
      deps.configurations.findRulesByContest('c2'),
      deps.slotStandings.findByContest('c2'),
    ]);

    const whole = buildContestConfiguration({ contestId: 'c1' });
    expect([one?.id ?? null, missing, setupOne?.scoring, setupNone, rulesOne, rulesNone]).toEqual(['c1', null, whole.scoring, null, whole.rules, null]);
    expect(standings).toEqual([STANDING]);
    expect(reads.contests.findWithDrawByIds).toHaveBeenCalledTimes(1);
    expect(reads.configurations.findScoringSetupByContests).toHaveBeenCalledTimes(1);
    expect(reads.configurations.findRulesByContests).toHaveBeenCalledTimes(1);
  });

  it('reads the roster and bracket scoring asked for together once each, answering a contest with none with null', async () => {
    const { reads, deps } = ports();

    const answers = await Promise.all([
      deps.configurations.findRosterScoringByContest('c1'), deps.configurations.findRosterScoringByContest('c2'),
      deps.configurations.findBracketScoringByContest('c1'), deps.configurations.findBracketScoringByContest('c2'),
    ]);

    const { scoring } = buildContestConfiguration({ contestId: 'c1' });
    expect(answers.map((answer) => answer?.scoring ?? null)).toEqual([scoring, null, scoring, null]);
    expect(reads.configurations.findRosterScoringByContests).toHaveBeenCalledTimes(1);
    expect(reads.configurations.findBracketScoringByContests).toHaveBeenCalledTimes(1);
  });

  it('gives each contest its entries in one read, and its submitted entries, of any slot or of one, in one other', async () => {
    const { reads, deps } = ports();

    const answers = await Promise.all([
      deps.entries.findByContestWithSquad('c1'),
      deps.entries.findByContestWithSquad('c2'),
      deps.entries.findSubmittedWithSquad('c1'),
      deps.entries.findSubmittedForSlot('c1', 'week-1'),
      deps.entries.findSubmittedForSlot('c1', 'week-2'),
    ]);

    expect(answers.map((rows) => rows.map((row) => row.id))).toEqual([['e1', 'e2'], ['e3'], ['e1'], ['e1'], []]);
    expect(reads.entries.findByContestsWithSquad).toHaveBeenCalledTimes(1);
    expect(reads.entries.findSubmittedByContestsWithSquad).toHaveBeenCalledTimes(1);
  });

  it('reads every asker\'s picks and game picks once, giving each only its own entries in its own events', async () => {
    const { reads, deps } = ports();

    const [picksOne, picksTwo, gameOne, gameTwo] = await Promise.all([
      deps.picks.findByEntriesAndEvents(['e1'], ['week-1']),
      deps.picks.findByEntriesAndEvents(['e3'], ['week-1']),
      deps.predictions.findByEntriesAndEvent(['e1', 'e3'], 'week-1'),
      deps.predictions.findByEntriesAndEvents(['e3'], ['week-2']),
    ]);

    expect([picksOne, picksTwo].map((rows) => rows.map((row) => row.id))).toEqual([['p1'], []]);
    expect([gameOne, gameTwo].map((rows) => rows.map((row) => row.id))).toEqual([['g1'], ['g2']]);
    expect(reads.picks.findByEntriesAndEvents).toHaveBeenCalledWith(['e1', 'e3'], ['week-1']);
    expect(reads.predictions.findByEntriesAndEvents).toHaveBeenCalledTimes(1);
  });

  it('answers events and participants as their ports do, in one read each, and asks the games of the readers\' own batches', async () => {
    const { reads, batchedFields, deps } = ports();

    const [events, people] = await Promise.all([deps.sportEvents.findContestEvents(['week-1']), deps.participants.findByIds(['p-1'])]);

    expect([events.map((row) => row.id), people.map((row) => row.id)]).toEqual([['week-1'], ['p-1']]);
    expect(reads.sportEvents.findContestEvents).toHaveBeenCalledTimes(1);
    expect(deps.eventField).toBe(batchedFields);
  });

  it('reads what settlement saved for every contest together, one read of each kind, giving each asker its own', async () => {
    const { reads, deps } = ports();

    const [slotsOne, slotsTwo, weeks, eventPicks, seasonPicks] = await Promise.all([
      deps.slotStandings.findSettledGameSlots(['c1']),
      deps.slotStandings.findSettledGameSlots(['c2']),
      Promise.all([deps.slotStandings.findSettledSurvivorWeeks(['e1', 'e2']), deps.slotStandings.findSettledSurvivorWeeks(['e3'])]),
      Promise.all([deps.slotStandings.findSettledPicks(['s1']), deps.slotStandings.findSettledPicks(['s2'])]),
      Promise.all([deps.slotStandings.findSettledSeasonTeamPicks(['s1']), deps.slotStandings.findSettledSeasonTeamPicks(['s2'])]),
    ]);

    expect([slotsOne, slotsTwo].map((slots) => slots.map((slot) => slot.contestId))).toEqual([['c1'], ['c2']]);
    expect(weeks.map((rows) => rows.map((row) => row.contestEntryId))).toEqual([['e1', 'e2'], ['e3']]);
    expect(eventPicks.map((rows) => rows.map((row) => row.pickId))).toEqual([['event-pick-s1'], ['event-pick-s2']]);
    expect(seasonPicks.map((rows) => rows.map((row) => row.pickId))).toEqual([['season-pick-s1'], ['season-pick-s2']]);
    for (const read of [reads.slotStandings.findSettledGameSlots, reads.slotStandings.findSettledSurvivorWeeks, reads.slotStandings.findSettledPicks, reads.slotStandings.findSettledSeasonTeamPicks]) expect(read).toHaveBeenCalledTimes(1);
  });

  it('reads the picks of the weeks several boards ask about once, giving each only its own entries in its own weeks', async () => {
    const { reads, deps } = ports();

    const [one, two, none] = await Promise.all([
      deps.predictions.findInSeasonSlots(['e1', 'e3'], ['season-week-1']),
      deps.predictions.findInSeasonSlots(['e3'], ['season-week-2']),
      deps.predictions.findInSeasonSlots(['e3'], ['season-week-1']),
    ]);

    expect([one, two, none].map((rows) => rows.map((row) => row.id))).toEqual([['g1'], ['g2'], []]);
    expect(reads.predictions.findInSeasonSlots.mock.calls).toEqual([[['e1', 'e3'], ['season-week-1', 'season-week-2']]]);
  });
});
