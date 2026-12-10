/**
 * A squares contest's boxes, digits and frozen winners (#711) held in memory against an
 * `InMemoryContestWorld`, so squares tests assert stored boxes, entry statuses and winners rather
 * than calls. It keeps the Prisma repository's rules: one holder per box, the box limit per entry,
 * nothing changes once the digits are drawn, and the draw submits every entry holding a box.
 */
import type {
  ContestEntrySquareClaim,
  ContestEntrySquareClaimResult,
  ContestEntrySquareClearResult,
  ContestEntrySquareKey,
  ContestSquaresDrawWrite,
  ContestSquaresRepository,
} from '@poolmaster/shared/db';
import {
  ContestEntryStatus,
  ContestStatus,
  MatchStatus,
  PeriodKind,
  ContestType,
  type SportEventRoundMatch,
  type ContestEntrySquare,
  type ContestSquaresDraw,
  type ContestSquaresWinner,
} from '@poolmaster/shared/domain';
import type { InMemoryContestWorld } from './in-memory-contest-world';

const boxKey = (contestId: string, rowIndex: number, columnIndex: number) => `${contestId}:${rowIndex}:${columnIndex}`;

export class InMemorySquares {
  readonly boxes = new Map<string, ContestEntrySquare>();
  readonly draws = new Map<string, ContestSquaresDraw>();
  readonly winners = new Map<string, ContestSquaresWinner[]>();

  constructor(
    private readonly world: InMemoryContestWorld,
    private readonly claimedAt: Date = new Date('2026-09-01T00:00:00.000Z'),
    /** The games the contests are played on, which the automatic draw's read looks at (#1760). */
    private readonly games: { matches: ReadonlyMap<string, SportEventRoundMatch> } = { matches: new Map() },
  ) {}

  /** Puts a box straight in the store, as a claim made before the test. */
  addBox(contestId: string, contestEntryId: string, rowIndex: number, columnIndex: number): ContestEntrySquare {
    const box: ContestEntrySquare = { contestId, contestEntryId, rowIndex, columnIndex, claimedByUserId: null, claimedAt: this.claimedAt };
    this.boxes.set(boxKey(contestId, rowIndex, columnIndex), box);
    return box;
  }

  boxesOf(contestId: string): ContestEntrySquare[] {
    return [...this.boxes.values()]
      .filter((box) => box.contestId === contestId)
      .sort((left, right) => left.rowIndex - right.rowIndex || left.columnIndex - right.columnIndex);
  }

  repo(): ContestSquaresRepository {
    return {
      findSquares: (contestId) => Promise.resolve(this.boxesOf(contestId)),
      claim: (claim) => Promise.resolve(this.claim(claim)),
      clear: (box) => Promise.resolve(this.clear(box)),
      findDraw: (contestId) => Promise.resolve(this.draws.get(contestId) ?? null),
      recordDraw: (draw) => Promise.resolve(this.recordDraw(draw)),
      findDueForAutoDraw: (now, kickoffBy) => Promise.resolve(this.findDueForAutoDraw(now, kickoffBy)),
      findWinners: (contestId) => Promise.resolve([...(this.winners.get(contestId) ?? [])]),
      replaceWinners: (contestId, winners) => {
        this.winners.set(contestId, [...winners]);
        return Promise.resolve();
      },
    };
  }

  /** As the Prisma read: open or live squares contests with no digits whose game is under way or kicks off (else its slot starts) by `kickoffBy` (a postponed game only while its kickoff is after `now`), or whose board is full, while the draw is open (game not over or cancelled, first period not scored). */
  private findDueForAutoDraw(now: Date, kickoffBy: Date): string[] {
    return [...this.world.contests.values()]
      .filter((contest) => contest.contestType === ContestType.SQUARES
        && (contest.status === ContestStatus.OPEN || contest.status === ContestStatus.ACTIVE)
        && !this.draws.has(contest.id))
      .filter((contest) => {
        const gameId = contest.squaresGame?.sportEventRoundMatchGameId;
        const match = [...this.games.matches.values()].find((candidate) => candidate.games.some((each) => each.id === gameId));
        const game = match?.games.find((each) => each.id === gameId);
        if (!match || !game) return false;
        if (game.status === MatchStatus.COMPLETED || game.status === MatchStatus.CANCELLED) return false;
        if (game.sideResults.some((side) => side.periodScores.some((period) => period.kind === PeriodKind.REGULAR && period.periodNumber === 1))) return false;
        if (game.status === MatchStatus.IN_PROGRESS || this.boxesOf(contest.id).length === 100) return true;
        // As `gameKickoffWhere`: Game 1 kicks off with its match, a later Game by its own date; a Game
        // with neither goes by its slot's start, as Postgres reads it (#2985), a world slot with no
        // start of its own starting with its event, as its covered slots say.
        const slot = this.world.seasonSlots.get(match.slot.seasonSlotId);
        const kickoff = (game.gameNumber === 1 ? match.scheduledDate : game.scheduledDate)
          ?? slot?.startsAt ?? (slot ? this.world.sportEvents.get(slot.sportEventId)?.startDate : undefined);
        if (kickoff === undefined || kickoff > kickoffBy) return false;
        // A postponed game (the only other status left) counts only while its kickoff is ahead (#2701).
        if (game.status === MatchStatus.SCHEDULED) return true;
        return kickoff > now;
      })
      .map((contest) => contest.id);
  }

  private claim(claim: ContestEntrySquareClaim): ContestEntrySquareClaimResult {
    if (this.draws.has(claim.contestId)) return 'drawn';
    const key = boxKey(claim.contestId, claim.rowIndex, claim.columnIndex);
    if (this.boxes.has(key)) return 'taken';
    const held = this.boxesOf(claim.contestId).filter((box) => box.contestEntryId === claim.contestEntryId).length;
    if (held >= claim.maxSquaresPerEntry) return 'limitReached';
    this.boxes.set(key, {
      contestId: claim.contestId,
      contestEntryId: claim.contestEntryId,
      rowIndex: claim.rowIndex,
      columnIndex: claim.columnIndex,
      claimedByUserId: claim.claimedByUserId,
      claimedAt: this.claimedAt,
    });
    return 'claimed';
  }

  private clear(box: ContestEntrySquareKey): ContestEntrySquareClearResult {
    if (this.draws.has(box.contestId)) return 'drawn';
    const key = boxKey(box.contestId, box.rowIndex, box.columnIndex);
    if (this.boxes.get(key)?.contestEntryId !== box.contestEntryId) return 'empty';
    this.boxes.delete(key);
    return 'cleared';
  }

  private recordDraw(draw: ContestSquaresDrawWrite): ContestEntrySquare[] | 'alreadyDrawn' {
    if (this.draws.has(draw.contestId)) return 'alreadyDrawn';
    this.draws.set(draw.contestId, draw);
    const holders = new Set(this.boxesOf(draw.contestId).map((box) => box.contestEntryId));
    for (const entryId of holders) {
      const entry = this.world.entries.get(entryId);
      if (!entry) continue;
      this.world.entries.set(entryId, {
        ...entry,
        // Squares keeps one row per entry: the draw submits it.
        slots: entry.slots.map((slot) => ({ ...slot, status: ContestEntryStatus.SUBMITTED, submittedAt: draw.drawnAt })),
      });
    }
    return this.boxesOf(draw.contestId);
  }
}
