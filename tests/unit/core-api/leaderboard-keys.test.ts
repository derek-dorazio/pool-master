import type { ContestLeaderboardInputVersions } from '@poolmaster/shared/db';
import { keyOf, leaderboardKeysOf } from '../../../packages/core-api/src/modules/contests/leaderboard-keys';
import { LeaderboardKind } from '../../../packages/core-api/src/modules/contests/leaderboard-kinds';

// The leaderboard cache's key (#3114, epic #3089 §2): a change that makes a prior board wrong moves
// the structural part, a results change moves only the results part, and nothing else moves either.

function versions(overrides: Partial<ContestLeaderboardInputVersions> = {}): ContestLeaderboardInputVersions {
  return {
    contestId: 'contest-1',
    contestUpdatedAt: new Date('2026-12-20T12:00:00.000Z'),
    entryCount: 3,
    latestEntryUpdatedAt: new Date('2026-12-20T13:00:00.000Z'),
    latestEntrySlotUpdatedAt: new Date('2026-12-20T14:00:00.000Z'),
    latestStandingUpdatedAt: null,
    latestTeamUpdatedAt: new Date('2026-12-20T11:00:00.000Z'),
    events: [{ sportEventId: 'event-a', resultsVersion: 2, scheduleVersion: 1, fieldVersion: 1, participantVersions: 4 }, { sportEventId: 'event-b', resultsVersion: 5, scheduleVersion: 1, fieldVersion: 1, participantVersions: 4 }],
    ...overrides,
  };
}

describe('keyOf', () => {
  it('gives the same key for the same inputs, whatever order the events come in', () => {
    expect(keyOf(versions())).toEqual(keyOf(versions({ events: [{ sportEventId: 'event-b', resultsVersion: 5, scheduleVersion: 1, fieldVersion: 1, participantVersions: 4 }, { sportEventId: 'event-a', resultsVersion: 2, scheduleVersion: 1, fieldVersion: 1, participantVersions: 4 }] })));
  });

  it('moves only the results part when an event\'s results version moves or settlement freezes a standing', () => {
    const before = keyOf(versions());

    for (const after of [
      keyOf(versions({ events: [{ sportEventId: 'event-a', resultsVersion: 3, scheduleVersion: 1, fieldVersion: 1, participantVersions: 4 }, { sportEventId: 'event-b', resultsVersion: 5, scheduleVersion: 1, fieldVersion: 1, participantVersions: 4 }] })),
      keyOf(versions({ latestStandingUpdatedAt: new Date('2026-12-20T15:00:00.000Z') })),
    ]) {
      expect(after.structural).toBe(before.structural);
      expect(after.results).not.toBe(before.results);
    }
  });

  it('moves the structural part when the contest, its entries, a submitted week, an event\'s schedule or the set of its events changes', () => {
    const before = keyOf(versions());

    for (const after of [
      keyOf(versions({ contestUpdatedAt: new Date('2026-12-20T12:00:01.000Z') })),
      keyOf(versions({ entryCount: 2 })),
      keyOf(versions({ latestEntryUpdatedAt: new Date('2026-12-20T13:00:01.000Z') })),
      keyOf(versions({ latestEntrySlotUpdatedAt: null })),
      // A kickoff, start or lock moved: the board's reveal moment may have moved with it.
      keyOf(versions({ events: [{ sportEventId: 'event-a', resultsVersion: 2, scheduleVersion: 2, fieldVersion: 1, participantVersions: 4 }, { sportEventId: 'event-b', resultsVersion: 5, scheduleVersion: 1, fieldVersion: 1, participantVersions: 4 }] })),
      // The same sum over another set of events is another key, not the same results.
      keyOf(versions({ events: [{ sportEventId: 'event-a', resultsVersion: 2, scheduleVersion: 1, fieldVersion: 1, participantVersions: 4 }, { sportEventId: 'event-c', resultsVersion: 5, scheduleVersion: 1, fieldVersion: 1, participantVersions: 4 }] })),
    ]) {
      expect(after.structural).not.toBe(before.structural);
    }
  });

  it('moves the structural part when an entered team is renamed, an event\'s field gets a new tier or price, or a participant on a field is corrected, so no board shows an old name (#3910)', () => {
    const before = keyOf(versions());
    const event = (overrides: Partial<ContestLeaderboardInputVersions['events'][number]>) => ({ sportEventId: 'event-a', resultsVersion: 2, scheduleVersion: 1, fieldVersion: 1, participantVersions: 4, ...overrides });
    const eventB = { sportEventId: 'event-b', resultsVersion: 5, scheduleVersion: 1, fieldVersion: 1, participantVersions: 4 };

    for (const after of [
      keyOf(versions({ latestTeamUpdatedAt: new Date('2026-12-20T11:00:01.000Z') })),
      keyOf(versions({ events: [event({ fieldVersion: 2 }), eventB] })),
      keyOf(versions({ events: [event({ participantVersions: 5 }), eventB] })),
    ]) {
      expect(after.structural).not.toBe(before.structural);
      expect(after.results).toBe(before.results);
    }
  });

  it('keys a contest with no entries, no submitted week and no events', () => {
    const empty = keyOf(versions({ entryCount: 0, latestEntryUpdatedAt: null, latestEntrySlotUpdatedAt: null, latestTeamUpdatedAt: null, events: [] }));

    expect(empty.results).toBe(JSON.stringify([0, null]));
    expect(empty.structural).not.toBe(keyOf(versions()).structural);
  });
});

describe('leaderboardKeysOf', () => {
  it('reads every subject\'s contest once, in one call, and gives a contest that is gone no key', async () => {
    const reads: string[][] = [];
    const keysOf = leaderboardKeysOf({
      findLeaderboardInputVersions: async (contestIds) => {
        reads.push([...contestIds]);
        return [versions()];
      },
    });
    const overall = { contestId: 'contest-1', kind: LeaderboardKind.PICK_EM, shownSlot: null };
    const week = { contestId: 'contest-1', kind: LeaderboardKind.PICK_EM, shownSlot: 'slot-1' };
    const gone = { contestId: 'contest-gone', kind: LeaderboardKind.ROSTER, shownSlot: null };

    const keys = await keysOf([overall, week, gone]);

    expect(reads).toEqual([['contest-1', 'contest-gone']]);
    expect([...keys.keys()]).toEqual([overall, week]);
    expect(keys.get(overall)).toEqual(keyOf(versions()));
    expect(keys.get(week)).toEqual(keyOf(versions()));
  });
});
