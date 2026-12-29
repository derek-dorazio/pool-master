/**
 * The squares boards' contract: the same cases against PrismaSquaresRepository and the in-memory
 * fake the squares service tests use (rules/testing-rules.md §2 *In-memory fakes*).
 */
import { randomUUID } from 'node:crypto';
import type { ContestRepository, ContestSquaresRepository } from '@poolmaster/shared/db';
import { ContestStatus, ContestType, MatchStatus, Sport, StartPrecision } from '@poolmaster/shared/domain';
import { PrismaContestRepository, PrismaSquaresRepository } from '../../../packages/core-api/src/adapters';
import { expectDefined } from '../../support/expect-defined';
import { InMemoryContestWorld } from '../../support/in-memory-contest-world';
import { InMemoryGamePicks } from '../../support/in-memory-game-picks';
import { InMemorySquares } from '../../support/in-memory-squares';
import { squaresGameOf } from '../../support/match-sides';
import { asWriteRouteCalls, cleanupTestData, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { describeRepositoryContract } from '../repository-contract';
import { seedSquaresContest, SQUARES_KICKOFF } from '../squares-fixture';
import { gameLocksAt, refreshEventLocks } from '../event-locks';
import { rowLocksOver } from '../../support/lock-code';

const HOUR = 60 * 60 * 1000;
const KICKOFF = SQUARES_KICKOFF;
/** A day before kickoff: before any board's lock, in either world. */
const EARLIER = new Date(KICKOFF.getTime() - 24 * HOUR);
const DRAWN_AT = new Date('2030-02-01T12:00:00.000Z');
const IN_ORDER = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

interface Board {
  contestId: string;
  entryIds: [string, string];
  userId: string;
  sportEventId: string;
  /** The game the board is drawn for. */
  gameId: string;
  /** The game's lock when the board was made: when its numbers draw (#3078). */
  locksAt: Date;
}

interface SquaresWorld {
  squares: ContestSquaresRepository;
  contests: Pick<ContestRepository, 'findSquaresOnGames'>;
  /** A new open squares board on its own game, kicking off at KICKOFF. */
  board(): Promise<Board>;
  /** Sets the status of the board's game. */
  setGameStatus(board: Board, status: MatchStatus): Promise<void>;
  /** Moves the board's match (and so its Game 1) to a kickoff of its own before its lock passes, answering the Game's new lock. */
  moveMatch(board: Board, kickoff: Date): Promise<Date>;
  setContestStatus(board: Board, status: ContestStatus): Promise<void>;
}

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

async function postgresWorld(): Promise<SquaresWorld> {
  const prisma = getPrisma();
  const games = new Map<string, string>();
  return {
    squares: asWriteRouteCalls(new PrismaSquaresRepository(getAppPrisma(), rowLocksOver(getAppPrisma()))),
    contests: asWriteRouteCalls(new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma()))),
    board: async () => {
      const fixture = await seedSquaresContest();
      games.set(fixture.contestId, fixture.gameId);
      return { contestId: fixture.contestId, entryIds: fixture.entryIds, userId: fixture.userId, sportEventId: fixture.sportEventId, gameId: fixture.gameOneId, locksAt: fixture.locksAt };
    },
    setGameStatus: async (board, status) => {
      await prisma.sportEventRoundMatchGame.updateMany({
        where: { sportEventRoundMatchId: expectDefined(games.get(board.contestId)) },
        data: { status, ...(status === MatchStatus.COMPLETED && { completedAt: KICKOFF }) },
      });
    },
    moveMatch: async (board, kickoff) => {
      await prisma.sportEventRoundMatch.update({ where: { id: expectDefined(games.get(board.contestId)) }, data: { scheduledDate: kickoff, scheduledDatePrecision: StartPrecision.DATE_TIME } });
      // The feed's move queues the lock-time job, which moves a lock that has not passed.
      await refreshEventLocks([board.sportEventId]);
      return expectDefined(await gameLocksAt(board.gameId), 'moved lock');
    },
    setContestStatus: async (board, status) => {
      await prisma.contest.update({ where: { id: board.contestId }, data: { status } });
    },
  };
}

function inMemoryWorld(): SquaresWorld {
  const world = new InMemoryContestWorld();
  const games = new InMemoryGamePicks(world);
  const squares = new InMemorySquares(world, DRAWN_AT, games);
  const matchOf = new Map<string, string>();
  let matchNumber = 0;
  const putMatch = (board: Board, change: (match: ReturnType<InMemoryGamePicks['addGame']>) => ReturnType<InMemoryGamePicks['addGame']>) => {
    const match = expectDefined(games.matches.get(expectDefined(matchOf.get(board.contestId))));
    games.putMatches([change(match)]);
  };
  return {
    squares: squares.repo(),
    contests: world.contestRepo(),
    board: async () => {
      const league = world.addLeague();
      const event = world.addSportEvent({ name: `Squares Event ${randomUUID().slice(0, 6)}`, startDate: KICKOFF, sport: Sport.FOOTBALL });
      matchNumber += 1;
      // Game 1 of its match, kicking off at KICKOFF and locked then.
      const match = games.addGame(event.id, matchNumber, KICKOFF);
      const contest = world.addContest(league.id, {
        status: ContestStatus.OPEN,
        contestType: ContestType.SQUARES,
        sportEventIds: [event.id],
        squaresGame: squaresGameOf(match.id),
        // Made in order, as the database stamps each row's createdAt.
        createdAt: new Date(Date.now() - 60_000 + matchNumber),
      });
      matchOf.set(contest.id, match.id);
      return { contestId: contest.id, entryIds: [randomUUID(), randomUUID()], userId: randomUUID(), sportEventId: event.id, gameId: squaresGameOf(match.id).sportEventRoundMatchGameId, locksAt: KICKOFF };
    },
    setGameStatus: async (board, status) => {
      putMatch(board, (match) => ({ ...match, status, games: match.games.map((game) => ({ ...game, status })) }));
    },
    moveMatch: async (board, kickoff) => {
      // The lock follows a kickoff that moves before it passes, as the lock-time job moves it.
      putMatch(board, (match) => ({ ...match, scheduledDate: kickoff, games: match.games.map((game) => ({ ...game, locksAt: kickoff })) }));
      return kickoff;
    },
    setContestStatus: async (board, status) => {
      const contest = expectDefined(world.contests.get(board.contestId));
      world.contests.set(board.contestId, { ...contest, status });
    },
  };
}

const claimOf = (board: Board, entry: 0 | 1, rowIndex: number, columnIndex: number, maxSquaresPerEntry = 10) => ({
  contestId: board.contestId, contestEntryId: board.entryIds[entry], rowIndex, columnIndex, claimedByUserId: board.userId, maxSquaresPerEntry,
});

const drawOf = (board: Board) => ({
  contestId: board.contestId, seed: 'contract-seed', rowDigits: IN_ORDER, columnDigits: [...IN_ORDER].reverse(),
  drawnByUserId: board.userId, sportEventId: board.sportEventId, drawnAt: DRAWN_AT,
});

const placed = (boxes: ReadonlyArray<{ contestEntryId: string; rowIndex: number; columnIndex: number }>) => boxes.map((box) => [box.contestEntryId, box.rowIndex, box.columnIndex]);

describeRepositoryContract<SquaresWorld>(
  'ContestSquaresRepository',
  { postgres: postgresWorld, inMemory: inMemoryWorld },
  (world) => {
    describe('ContestRepository.findSquaresOnGames', () => {
      it('answers the squares contests drawn for the games oldest first, narrowed by status, not a board on another game', async () => {
        const w = world();
        const first = await w.board();
        const second = await w.board();
        const other = await w.board();
        await w.setContestStatus(second, ContestStatus.COMPLETED);
        const every = Object.values(ContestStatus);
        const contestIds = async (statuses: readonly ContestStatus[]) =>
          (await w.contests.findSquaresOnGames([first.gameId, second.gameId], statuses)).map((contest) => contest.id);
        expect(await contestIds(every)).toEqual([first.contestId, second.contestId]);
        expect(await contestIds(every.filter((status) => status !== ContestStatus.COMPLETED))).toEqual([first.contestId]);
        expect(await contestIds([ContestStatus.COMPLETED])).toEqual([second.contestId]);
        expect(await w.contests.findSquaresOnGames([], every)).toEqual([]);
        expect((await w.contests.findSquaresOnGames([other.gameId], every)).map((contest) => contest.id)).toEqual([other.contestId]);
      });
    });

    describe('ContestSquaresRepository.findSquareAt', () => {
      it('answers the box claimed at that row and column of that contest, and null where nobody holds one', async () => {
        const w = world();
        const [mine, other] = [await w.board(), await w.board()];
        await w.squares.claim(claimOf(mine, 0, 3, 1));
        await w.squares.claim(claimOf(mine, 1, 1, 3));
        await w.squares.claim(claimOf(other, 0, 5, 5));
        expect(await w.squares.findSquareAt(mine.contestId, 3, 1)).toEqual((await w.squares.findSquares(mine.contestId)).find((box) => box.rowIndex === 3));
        expect(await w.squares.findSquareAt(mine.contestId, 3, 3)).toBeNull();
        expect(await w.squares.findSquareAt(mine.contestId, 5, 5)).toBeNull();
      });
    });

    describe('ContestSquaresRepository.findSquares', () => {
      it('answers the contest\'s claimed boxes by row then column, none of another contest', async () => {
        const w = world();
        const [mine, other] = [await w.board(), await w.board()];
        await w.squares.claim(claimOf(mine, 0, 3, 1));
        await w.squares.claim(claimOf(mine, 1, 0, 7));
        await w.squares.claim(claimOf(mine, 0, 0, 2));
        await w.squares.claim(claimOf(other, 0, 5, 5));
        expect(placed(await w.squares.findSquares(mine.contestId))).toEqual([
          [mine.entryIds[0], 0, 2],
          [mine.entryIds[1], 0, 7],
          [mine.entryIds[0], 3, 1],
        ]);
      });
    });

    describe('ContestSquaresRepository.countSquares', () => {
      it('counts the contest\'s claimed boxes and none of another contest\'s, zero before any claim', async () => {
        const w = world();
        const [mine, other] = [await w.board(), await w.board()];
        expect(await w.squares.countSquares(mine.contestId)).toBe(0);
        await w.squares.claim(claimOf(mine, 0, 3, 1));
        await w.squares.claim(claimOf(mine, 1, 0, 7));
        await w.squares.claim(claimOf(other, 0, 5, 5));
        expect(await w.squares.countSquares(mine.contestId)).toBe(2);
      });
    });

    describe('ContestSquaresRepository.claim', () => {
      it('claims an empty box, refuses a taken one and one past the entry\'s limit, and lets the same box be claimed on another contest', async () => {
        const w = world();
        const [mine, other] = [await w.board(), await w.board()];
        expect(await w.squares.claim(claimOf(mine, 0, 1, 1, 2))).toBe('claimed');
        expect(await w.squares.claim(claimOf(mine, 1, 1, 1, 2))).toBe('taken');
        expect(await w.squares.claim(claimOf(mine, 0, 1, 2, 2))).toBe('claimed');
        expect(await w.squares.claim(claimOf(mine, 0, 1, 3, 2))).toBe('limitReached');
        expect(await w.squares.claim(claimOf(mine, 1, 1, 3, 2))).toBe('claimed');
        expect(await w.squares.claim(claimOf(other, 0, 1, 1, 2))).toBe('claimed');
      });

      it('refuses any claim once the contest\'s digits are drawn', async () => {
        const w = world();
        const board = await w.board();
        await w.squares.recordDraw(drawOf(board));
        expect(await w.squares.claim(claimOf(board, 0, 4, 4))).toBe('drawn');
      });
    });

    describe('ContestSquaresRepository.recordDraw', () => {
      it('records the digits once, answering the contest\'s boxes as drawn, and alreadyDrawn the second time', async () => {
        const w = world();
        const [board, other] = [await w.board(), await w.board()];
        await w.squares.claim(claimOf(board, 1, 2, 2));
        await w.squares.claim(claimOf(board, 0, 0, 9));
        await w.squares.claim(claimOf(other, 0, 0, 0));
        const drawn = await w.squares.recordDraw(drawOf(board));
        expect(drawn === 'alreadyDrawn' ? drawn : placed(drawn)).toEqual([[board.entryIds[0], 0, 9], [board.entryIds[1], 2, 2]]);
        expect(await w.squares.recordDraw(drawOf(board))).toBe('alreadyDrawn');
        expect(await w.squares.claim(claimOf(other, 0, 1, 1))).toBe('claimed');
      });
    });

    describe('ContestSquaresRepository.findDueForAutoDraw', () => {
      const justBefore = (at: Date) => new Date(at.getTime() - 1);

      it('finds an undrawn open board at its Game\'s stored lock, and not a moment before (#3078)', async () => {
        const w = world();
        const board = await w.board();
        expect(await w.squares.findDueForAutoDraw(justBefore(board.locksAt))).not.toContain(board.contestId);
        expect(await w.squares.findDueForAutoDraw(board.locksAt)).toContain(board.contestId);
      });

      it('follows a kickoff moved before the lock passed, the board drawing at the new lock', async () => {
        const w = world();
        const board = await w.board();
        const newLock = await w.moveMatch(board, new Date(KICKOFF.getTime() + 2 * HOUR));
        expect(await w.squares.findDueForAutoDraw(board.locksAt)).not.toContain(board.contestId);
        expect(await w.squares.findDueForAutoDraw(newLock)).toContain(board.contestId);
      });

      it('finds no board before its lock whatever its game\'s status, and at the lock none whose game is over or cancelled (#3074 rule 9)', async () => {
        const w = world();
        const [underWay, over, cancelled] = [await w.board(), await w.board(), await w.board()];
        await w.setGameStatus(underWay, MatchStatus.IN_PROGRESS);
        await w.setGameStatus(over, MatchStatus.COMPLETED);
        await w.setGameStatus(cancelled, MatchStatus.CANCELLED);
        expect(await w.squares.findDueForAutoDraw(justBefore(underWay.locksAt))).not.toContain(underWay.contestId);
        expect(await w.squares.findDueForAutoDraw(underWay.locksAt)).toContain(underWay.contestId);
        expect(await w.squares.findDueForAutoDraw(KICKOFF)).not.toContain(over.contestId);
        expect(await w.squares.findDueForAutoDraw(KICKOFF)).not.toContain(cancelled.contestId);
      });

      it('keeps a postponed game\'s board due once its lock has passed (#2701 reversed)', async () => {
        const w = world();
        const board = await w.board();
        await w.setGameStatus(board, MatchStatus.POSTPONED);
        expect(await w.squares.findDueForAutoDraw(board.locksAt)).toContain(board.contestId);
        expect(await w.squares.findDueForAutoDraw(new Date(KICKOFF.getTime() + HOUR))).toContain(board.contestId);
      });

      it('finds no board that is drawn already, a draft, or completed', async () => {
        const w = world();
        const [drawn, draft, done] = [await w.board(), await w.board(), await w.board()];
        await w.squares.recordDraw(drawOf(drawn));
        await w.setContestStatus(draft, ContestStatus.DRAFT);
        await w.setContestStatus(done, ContestStatus.COMPLETED);
        const due = await w.squares.findDueForAutoDraw(KICKOFF);
        expect(due).not.toContain(drawn.contestId);
        expect(due).not.toContain(draft.contestId);
        expect(due).not.toContain(done.contestId);
      });

      it('finds a full board before its lock', async () => {
        const w = world();
        const [full, partly] = [await w.board(), await w.board()];
        for (let row = 0; row < 10; row += 1) {
          for (let column = 0; column < 10; column += 1) {
            await w.squares.claim(claimOf(full, ((row + column) % 2) as 0 | 1, row, column, 100));
            if (row === 0) await w.squares.claim(claimOf(partly, 0, row, column, 100));
          }
        }
        const due = await w.squares.findDueForAutoDraw(EARLIER);
        expect(due).toContain(full.contestId);
        expect(due).not.toContain(partly.contestId);
      });
    });
  },
);
