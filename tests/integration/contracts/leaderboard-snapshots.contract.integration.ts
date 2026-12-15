/**
 * The stored leaderboard boards' contract: the same cases against
 * PrismaContestLeaderboardSnapshotRepository and the in-memory fake the leaderboard tests use
 * (rules/testing-rules.md §2 *In-memory fakes*).
 */
import { randomUUID } from 'node:crypto';
import type { ContestLeaderboardSnapshotKey, ContestLeaderboardSnapshotRepository, ContestLeaderboardSnapshotWrite } from '@poolmaster/shared/db';
import { PrismaContestLeaderboardSnapshotRepository } from '../../../packages/core-api/src/adapters';
import { InMemoryLeaderboardSnapshots } from '../../support/in-memory-leaderboard-snapshots';
import { cleanupTestData, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { describeRepositoryContract } from '../repository-contract';
import { seedContest, seedEvent, seedLeague } from './postgres-rows';
import { standingSlotOfEventRow } from '../../support/contest-rows';

type Board = { label: string };

interface SnapshotsWorld {
  snapshots: ContestLeaderboardSnapshotRepository<Board>;
  /** A contest on `sportEventId`, with `slotId` one of its covered slots. */
  contestId: string;
  slotId: string;
  sportEventId: string;
  /** A contest on another event. */
  otherContestId: string;
}

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const AT = new Date('2031-03-01T12:00:00.000Z');

function write(contestId: string, contestSeasonSlotId: string | null, label: string, overrides: Partial<ContestLeaderboardSnapshotWrite<Board>> = {}): ContestLeaderboardSnapshotWrite<Board> {
  return { contestId, contestSeasonSlotId, boardFormat: 1, computedFrom: AT, contestUpdatedAt: AT, validUntil: null, board: { label }, ...overrides };
}

const keyText = ({ contestId, contestSeasonSlotId }: ContestLeaderboardSnapshotKey) => `${contestId}:${contestSeasonSlotId ?? 'default'}`;

describeRepositoryContract<SnapshotsWorld>(
  'ContestLeaderboardSnapshotRepository',
  {
    postgres: async () => {
      const { leagueId } = await seedLeague('Snapshot Contract');
      const sportEventId = await seedEvent();
      const contestId = await seedContest(leagueId, [sportEventId]);
      const otherContestId = await seedContest(leagueId, [await seedEvent()]);
      const slotId = await standingSlotOfEventRow(getPrisma(), contestId, sportEventId);
      return { snapshots: new PrismaContestLeaderboardSnapshotRepository<Board>(getAppPrisma()), contestId, slotId, sportEventId, otherContestId };
    },
    inMemory: () => {
      const contestId = randomUUID();
      const sportEventId = randomUUID();
      return {
        // Both contests are in one league, as the postgres world seeds them.
        snapshots: new InMemoryLeaderboardSnapshots<Board>((eventId) => (eventId === sportEventId ? [contestId] : []), () => 'league'),
        contestId,
        slotId: randomUUID(),
        sportEventId,
        otherContestId: randomUUID(),
      };
    },
  },
  (world) => {
    describe('ContestLeaderboardSnapshotRepository.countContestsWithBoardsOnEvent', () => {
      it('[leaves-others] counts the contests on the event that have a board stored, and their league, leaving out a contest on another event and one with no board', async () => {
        const { snapshots, contestId, sportEventId, otherContestId } = world();
        expect(await snapshots.countContestsWithBoardsOnEvent(sportEventId)).toEqual({ contests: 0, leagues: 0 });
        await snapshots.save(write(otherContestId, null, 'other'));
        expect(await snapshots.countContestsWithBoardsOnEvent(sportEventId)).toEqual({ contests: 0, leagues: 0 });
        await snapshots.save(write(contestId, null, 'default'));
        await snapshots.save(write(otherContestId, null, 'other again'));
        expect(await snapshots.countContestsWithBoardsOnEvent(sportEventId)).toEqual({ contests: 1, leagues: 1 });
      });
    });

    describe('ContestLeaderboardSnapshotRepository.deleteAll', () => {
      it('[leaves-others] deletes the boards of the keys named, of two contests at once, leaving the contest\'s slot board', async () => {
        const { snapshots, contestId, slotId, otherContestId } = world();
        await snapshots.save(write(contestId, null, 'default'));
        await snapshots.save(write(contestId, slotId, 'slot'));
        await snapshots.save(write(otherContestId, null, 'other'));
        await snapshots.deleteAll([{ contestId, contestSeasonSlotId: null }, { contestId: otherContestId, contestSeasonSlotId: null }]);
        expect([
          await snapshots.find({ contestId, contestSeasonSlotId: null }),
          await snapshots.find({ contestId: otherContestId, contestSeasonSlotId: null }),
          (await snapshots.find({ contestId, contestSeasonSlotId: slotId }))?.board.label,
        ]).toEqual([null, null, 'slot']);
      });

      it('deletes nothing for no keys', async () => {
        const { snapshots, contestId } = world();
        await snapshots.save(write(contestId, null, 'default'));
        await snapshots.deleteAll([]);
        expect((await snapshots.find({ contestId, contestSeasonSlotId: null }))?.board.label).toBe('default');
      });
    });

    describe('ContestLeaderboardSnapshotRepository.save, through PrismaContestLeaderboardSnapshotRepository.overwriteOlder', () => {
      it('[leaves-others] replaces only its own key\'s older board, leaving the contest\'s slot board and another contest\'s older board', async () => {
        const { snapshots, contestId, slotId, otherContestId } = world();
        await snapshots.save(write(contestId, null, 'old'));
        await snapshots.save(write(contestId, slotId, 'slot'));
        await snapshots.save(write(otherContestId, null, 'other old'));
        expect((await snapshots.save(write(contestId, null, 'new', { computedFrom: new Date(AT.getTime() + 1000) })))?.version).toBe(2);
        expect([
          (await snapshots.find({ contestId, contestSeasonSlotId: slotId }))?.version,
          (await snapshots.find({ contestId: otherContestId, contestSeasonSlotId: null }))?.board.label,
          (await snapshots.find({ contestId: otherContestId, contestSeasonSlotId: null }))?.version,
        ]).toEqual([1, 'other old', 1]);
      });
    });

    describe('ContestLeaderboardSnapshotRepository.findDefaultsByContests', () => {
      it('answers the asked contests\' default boards, not a slot\'s board or another contest\'s', async () => {
        const { snapshots, contestId, slotId, otherContestId } = world();
        await snapshots.save(write(contestId, null, 'default'));
        await snapshots.save(write(contestId, slotId, 'slot'));
        await snapshots.save(write(otherContestId, null, 'other'));
        expect((await snapshots.findDefaultsByContests([contestId])).map((snapshot) => snapshot.board.label)).toEqual(['default']);
      });
    });

    describe('ContestLeaderboardSnapshotRepository.findKeysByContestsOrEvents', () => {
      it('answers the keys of every board of the asked contests and of the contests on the asked events, none of another contest', async () => {
        const { snapshots, contestId, slotId, sportEventId, otherContestId } = world();
        await snapshots.save(write(contestId, null, 'default'));
        await snapshots.save(write(contestId, slotId, 'slot'));
        await snapshots.save(write(otherContestId, null, 'other'));
        const byEvent = await snapshots.findKeysByContestsOrEvents([], [sportEventId]);
        expect(byEvent.map(keyText).sort()).toEqual([keyText({ contestId, contestSeasonSlotId: null }), keyText({ contestId, contestSeasonSlotId: slotId })].sort());
        expect((await snapshots.findKeysByContestsOrEvents([otherContestId], [])).map(keyText)).toEqual([keyText({ contestId: otherContestId, contestSeasonSlotId: null })]);
        expect(await snapshots.findKeysByContestsOrEvents([], [randomUUID()])).toEqual([]);
      });
    });

    describe('ContestLeaderboardSnapshotRepository.save', () => {
      it('keeps a stored board computed at the same moment or later, and replaces one computed earlier, moving the version up', async () => {
        const { snapshots, contestId } = world();
        expect((await snapshots.save(write(contestId, null, 'first')))?.version).toBe(1);
        expect(await snapshots.save(write(contestId, null, 'same moment'))).toBeNull();
        expect(await snapshots.save(write(contestId, null, 'older', { computedFrom: new Date(AT.getTime() - 1000) }))).toBeNull();
        expect((await snapshots.save(write(contestId, null, 'newer', { computedFrom: new Date(AT.getTime() + 1000) })))?.version).toBe(2);
        expect((await snapshots.find({ contestId, contestSeasonSlotId: null }))?.board.label).toBe('newer');
      });

      it('replaces a board stored under an older format, never one stored under a newer one', async () => {
        const { snapshots, contestId } = world();
        await snapshots.save(write(contestId, null, 'format 2', { boardFormat: 2 }));
        expect(await snapshots.save(write(contestId, null, 'format 1, later', { boardFormat: 1, computedFrom: new Date(AT.getTime() + 1000) }))).toBeNull();
        expect((await snapshots.save(write(contestId, null, 'format 3, same moment', { boardFormat: 3 })))?.board.label).toBe('format 3, same moment');
      });
    });
  },
);
