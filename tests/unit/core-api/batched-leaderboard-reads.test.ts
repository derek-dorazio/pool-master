import { ContestEntryStatus } from '@poolmaster/shared/domain';
import { LEADERBOARD_BOARD_FORMAT, LeaderboardKind } from '../../../packages/core-api/src/modules/contests/leaderboard-snapshots';
import type {
  ContestEntryEventPick,
  ContestEntrySeasonPrediction,
  ContestEntrySlotStandingResult,
  ContestEntryWithSquad,
  ContestLeaderboardSnapshot,
} from '@poolmaster/shared/db';
import { batchedLeaderboardDeps } from '../../../packages/core-api/src/modules/contests/batched-leaderboard-reads';
import type { StoredLeaderboard } from '../../../packages/core-api/src/modules/contests/service';
import { buildContest, buildContestConfiguration, buildParticipant, buildPickEmLeaderboard, buildSportEvent } from '../../factories';
import { fieldReads } from '../../support/field-reads';
import { InMemoryContestWorld } from '../../support/in-memory-contest-world';
import { legacyMatch } from '../../support/match-sides';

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
    id, contestEntryId, sportEventId, sportEventRoundMatchId: `match-${id}`, sportEventParticipantId: `sep-${id}`, participantId: null,
    fedSeasonSeatId: null, confidence: null, pickedAt: T, void: null, createdAt: T, updatedAt: T,
  };
}

function snapshot(contestId: string, contestSeasonSlotId: string | null, version: number): ContestLeaderboardSnapshot<StoredLeaderboard> {
  return { contestId, contestSeasonSlotId, version, boardFormat: LEADERBOARD_BOARD_FORMAT, computedFrom: T, contestUpdatedAt: T, validUntil: null, board: { kind: LeaderboardKind.PICK_EM, board: buildPickEmLeaderboard() } };
}

const STANDING: ContestEntrySlotStandingResult = {
  id: 'standing-1', contestId: 'c2', contestEntryId: 'e3', contestSeasonSlotId: 'week-2', position: 1, displayPosition: '1',
  scoredPickCount: 1, totalScore: 3, asOf: T, settledAt: T,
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
  const matches = [legacyMatch({ id: 'm2', sportEventId: 'week-2' }), legacyMatch({ id: 'm1', sportEventId: 'week-1' })];
  const snapshots = [snapshot('c1', null, 1), snapshot('c2', null, 4), snapshot('c2', 'slot-2', 7)];
  const batchedFieldReads = fieldReads(async () => []);
  const reads = {
    contests: { ...world.contestRepo(), findByIds: jest.fn(async (ids: readonly string[]) => contests.filter((row) => ids.includes(row.id))) },
    configurations: {
      ...world.configurationRepo(),
      findByContests: jest.fn(async (ids: readonly string[]) => ids.filter((id) => id === 'c1').map((contestId) => buildContestConfiguration({ contestId }))),
    },
    slotStandings: { ...world.slotStandingRepo(), findByContests: jest.fn(async (_ids: readonly string[]) => [STANDING]) },
    entries: { ...world.entryRepo(), findByContestsWithSquad: jest.fn(async (ids: readonly string[]) => entries.filter((row) => ids.includes(row.contestId))) },
    picks: { ...world.pickRepo(), findByEntriesAndEvents: jest.fn(async (_entryIds: readonly string[], _eventIds: readonly string[]) => picks) },
    sportEvents: { ...world.sportEventRepo(), findByIds: jest.fn(async (ids: readonly string[]) => ids.map((id) => buildSportEvent({ id }))) },
    matches: { findBySportEvent: async () => [], findBySportEvents: jest.fn(async (_ids: readonly string[]) => matches) },
    predictions: { findByEntriesAndEvent: async () => [], findByEntriesAndEvents: jest.fn(async (_entryIds: readonly string[], _eventIds: readonly string[]) => predictions) },
    participants: { findByIds: jest.fn(async (ids: readonly string[]) => ids.map((id) => buildParticipant({ id }))) },
    leaderboardSnapshots: Object.assign(world.leaderboardSnapshots, {
      findDefaultsByContests: jest.fn(async (ids: readonly string[]) => snapshots.filter((row) => ids.includes(row.contestId) && row.contestSeasonSlotId === null)),
      find: jest.fn(async (key: { contestId: string; contestSeasonSlotId: string | null }) => snapshots.find((row) => row.contestId === key.contestId && row.contestSeasonSlotId === key.contestSeasonSlotId) ?? null),
    }),
    eventParticipants: { ...fieldReads(async () => []), batchedFieldReads: () => batchedFieldReads },
  };
  return { reads, batchedFieldReads, deps: batchedLeaderboardDeps(world.contestServiceDeps(reads)) };
}

describe('batchedLeaderboardDeps', () => {
  it('reads the contests, configurations and standings asked for together once each, and answers a contest or configuration not found with null', async () => {
    const { reads, deps } = ports();

    const [one, missing, rulesOne, rulesNone, standings] = await Promise.all([
      deps.contests.findById('c1'),
      deps.contests.findById('gone'),
      deps.configurations.findByContest('c1'),
      deps.configurations.findByContest('c2'),
      deps.slotStandings.findByContest('c2'),
    ]);

    expect([one?.id ?? null, missing, rulesOne?.contestId ?? null, rulesNone]).toEqual(['c1', null, 'c1', null]);
    expect(standings).toEqual([STANDING]);
    expect(reads.contests.findByIds).toHaveBeenCalledTimes(1);
    expect(reads.configurations.findByContests).toHaveBeenCalledTimes(1);
  });

  it('gives each contest its entries, only those submitted for a slot when asked, in one read', async () => {
    const { reads, deps } = ports();

    const [all, submitted, other] = await Promise.all([
      deps.entries.findByContestWithSquad('c1'),
      deps.entries.findByContestWithSquad('c1', { submittedFor: 'week-1' }),
      deps.entries.findByContestWithSquad('c2', {}),
    ]);

    expect([all.map((row) => row.id), submitted.map((row) => row.id), other.map((row) => row.id)]).toEqual([['e1', 'e2'], ['e1'], ['e3']]);
    expect(reads.entries.findByContestsWithSquad).toHaveBeenCalledTimes(1);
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

  it('answers events, participants and matches as their ports do, matches by event, in one read each', async () => {
    const { reads, batchedFieldReads, deps } = ports();

    const [events, people, weekTwo, both] = await Promise.all([
      deps.sportEvents.findByIds(['week-1']),
      deps.participants.findByIds(['p-1']),
      deps.matches.findBySportEvent('week-2'),
      deps.matches.findBySportEvents(['week-2', 'week-1', 'week-2']),
    ]);

    expect([events.map((row) => row.id), people.map((row) => row.id)]).toEqual([['week-1'], ['p-1']]);
    expect([weekTwo.map((row) => row.id), both.map((row) => row.id)]).toEqual([['m2'], ['m1', 'm2']]);
    expect(reads.matches.findBySportEvents).toHaveBeenCalledTimes(1);
    expect(deps.eventParticipants).toBe(batchedFieldReads);
  });

  it('reads every contest\'s default board in one read, a slot\'s board on its own, and answers a board never stored with null', async () => {
    const { reads, deps } = ports();

    const answers = await Promise.all([
      deps.leaderboardSnapshots.find({ contestId: 'c1', contestSeasonSlotId: null }),
      deps.leaderboardSnapshots.find({ contestId: 'c2', contestSeasonSlotId: null }),
      deps.leaderboardSnapshots.find({ contestId: 'c3', contestSeasonSlotId: null }),
      deps.leaderboardSnapshots.find({ contestId: 'c2', contestSeasonSlotId: 'slot-2' }),
    ]);

    expect(answers.map((snapshot) => snapshot?.version ?? null)).toEqual([1, 4, null, 7]);
    expect(reads.leaderboardSnapshots.findDefaultsByContests.mock.calls).toEqual([[['c1', 'c2', 'c3']]]);
    expect(reads.leaderboardSnapshots.find.mock.calls).toEqual([[{ contestId: 'c2', contestSeasonSlotId: 'slot-2' }]]);
  });
});
