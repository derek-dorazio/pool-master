/**
 * Squares contests (#711): the grid's read, and its three actions, claiming a box, clearing one
 * and drawing the digits. Squares has no lineup and no game picks, so it has neither a selection
 * engine nor a prediction engine; this service is the whole of it. Every read starts from the
 * contest's Game, by its id (#2019), never by its place in its match.
 *
 * Claiming and clearing are open while the contest is OPEN, its digits are not drawn and its Game
 * has not kicked off. The draw is open from the contest's release until the first period's score
 * is entered (design Q3.5): claiming closes at kickoff either way, so nobody picks a box knowing
 * its digits.
 *
 * The digits are drawn automatically (#1760, Derek 2026-11-17) at the first of two moments: the
 * claim that fills the board, or five minutes before kickoff (`SquaresAutoDrawScheduler`, whose
 * sweep also draws a full board whose draw at the filling claim failed). The
 * commissioner may draw earlier by hand. Either way it is the one draw path below, so a draw is
 * recorded once, under the contest lock, and its receipts go out once.
 */

import type { Clock } from '../../core/clock';
import { randomBytes } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type {
  ContestConfigurationRepository,
  ContestEntryRepository,
  ContestEntryStandingRepository,
  EntryName,
  ContestRepository,
  ContestSquaresRepository,
  LeagueMembershipRepository,
  SportLeagueParticipantRepository,
  SportEventParticipantRepository,
  SquadMembershipRepository,
} from '@poolmaster/shared/db';
import type { EntryWithSquadReads } from '../contest-entries';
import {
  CodedError, ContestStatus,
  ContestType,
  SQUARES_GRID_SIZE,
  hasRoomForSquare,
  squaresLiveBox,
  squaresScoreLines,
  squaresScoringMoments,
  squaresWinners,
  isActiveSquadMembership,
  isLocked,
  type ContestRow,
  type ContestWithDraw,
  type ContestEntrySquare,
  type ContestSquaresDraw,
  type SlotPeriods,
  type SportEventRoundMatchStructure,
  type SportEventRoundMatchGame,
  type SquaresLiveBox,
  type SquaresScoreLines,
  type SquaresMoment,
  gameKickoffOf,
  squaresMomentsOf,
  matchParticipantIds,
  sideParticipantId,
  startingSlotOf,
  doesContestTakePicks,
  isContestVisibleToMembers,
  isLeagueReadOnly,
  managesLeague,
  isMatchDecided,
  squaresCheckTimesOf,
  type CheckTimes,
} from '@poolmaster/shared/domain';
import { errorMessage } from '../../core/error-message';
import { seededShuffle } from './selection-engines/random-draw';
import type { GameResultsReads } from '../events/game-results-reader';
import { selectionErrors } from './selection-errors';
import type { SquaresDrawnNotice } from '../notifications/entry-receipts';

const SQUARES_BOX_COUNT = SQUARES_GRID_SIZE * SQUARES_GRID_SIZE;

/** How a board's automatic draw went: drawn now, drawn already (by hand or a race), not yet due, or past drawing. */
export type SquaresAutoDrawOutcome = 'drawn' | 'alreadyDrawn' | 'notDue' | 'closed';

export interface SquaresServiceDeps {
  contests: Pick<ContestRepository, 'findWithDrawById'>;
  configurations: Pick<ContestConfigurationRepository, 'findRulesByContest'>;
  entries: Pick<ContestEntryRepository, 'findNameInContest' | 'findNamesByContest' | 'findIdsByContestAndSquad'>;
  /** What a draw's receipts name each entry's team by. */
  entriesWithSquads: Pick<EntryWithSquadReads, 'findNamesByContestWithSquad'>;
  memberships: Pick<LeagueMembershipRepository, 'findByLeagueAndUser'>;
  squadMemberships: Pick<SquadMembershipRepository, 'findBySquadAndUser' | 'findByLeagueAndUser'>;
  gameResults: Pick<GameResultsReads, 'gameResult'>;
  field: Pick<SportEventParticipantRepository, 'findByIds'>;
  participants: Pick<SportLeagueParticipantRepository, 'findByIds'>;
  squares: Pick<ContestSquaresRepository, 'claim' | 'clear' | 'countSquares' | 'findDraw' | 'findSquareAt' | 'findSquares' | 'findWinners' | 'recordDraw'>;
  standings: Pick<ContestEntryStandingRepository, 'findByContest'>;
  /** Sends each entry with a box a receipt of its boxes' numbers once they are drawn (#867); none sends nothing. */
  receipts?: SquaresDrawnNotice;
  now: Clock;
  /** The seed the digits are shuffled by; a fresh random one per draw unless given. */
  drawSeed?: () => string;
  logger?: FastifyBaseLogger;
}

/** Who is acting: a signed-in user, and whether they are a root admin (who may act as commissioner). */
export interface SquaresActor {
  userId: string;
  isRootAdmin: boolean;
}

export interface SquaresBox {
  rowIndex: number;
  columnIndex: number;
  contestEntryId: string;
  entryName: string;
}

/** A scoring moment's winning box on the board, with the moment's score as the Game now has it. */
export interface SquaresBoardWinner extends SquaresMoment {
  rowIndex: number;
  columnIndex: number;
  contestEntryId: string | null;
  entryName: string | null;
  /** Side 1's score at the moment; null when the Game no longer has it (a correction since). */
  rowScore: number | null;
  /** Side 2's score at the moment; null as `rowScore`. */
  columnScore: number | null;
}

export interface SquaresBoardEntry {
  contestEntryId: string;
  entryName: string;
  /** The team the entry belongs to, which the entry's (i) peek reads on demand (#1564). */
  squadId: string;
  boxCount: number;
  /** The code a claim for this entry is refused with now; null while it can claim an empty box. */
  claimRefusal: 'SQUARES_CLAIMING_CLOSED' | 'SQUARES_BOX_LIMIT_REACHED' | null;
  displayPosition: string | null;
}

/** The grid as the board read answers it. */
export interface SquaresBoard {
  contest: ContestRow;
  maxSquaresPerEntry: number;
  /** The periods the game is played in, its slot's (#2047): its scoring moments are each period's end. */
  periods: SlotPeriods;
  /** The match the contest's Game is a Game of, as its shape: its sides and its kickoff. */
  match: SportEventRoundMatchStructure;
  /** The Game the contest is played on. */
  game: SportEventRoundMatchGame;
  /** The Game's score by period, side 1's and side 2's, and the period being played (#2019). */
  scoreLines: SquaresScoreLines;
  /** The box winning the period being played, by the score now; null unless drawn and live. */
  liveBox: SquaresLiveBox | null;
  /** Side 1's team name, down the side. */
  rowTeamName: string | null;
  /** Side 2's team name, across the top. */
  columnTeamName: string | null;
  claimsOpen: boolean;
  drawOpen: boolean;
  boxes: SquaresBox[];
  digits: ContestSquaresDraw | null;
  /** Every moment the board can pay at, in order, with which is the final one. */
  scoringMoments: SquaresMoment[];
  winners: SquaresBoardWinner[];
  entries: SquaresBoardEntry[];
  /** The entry the viewer claims for until they choose another (#4683): theirs, else for a commissioner the first, else none. */
  claimOpensOnEntryId: string | null;
  /** When the board was read, and when to read it again (#4400). */
  times: CheckTimes;
}

/** The grid before it is answered to a viewer: everything every viewer of a contest sees alike. */
type SquaresGrid = Omit<SquaresBoard, 'claimOpensOnEntryId'>;

/** A squares contest and the one Game it is played on: what the draw reads (`drawContextOf`), and what every board is drawn from. */
interface SquaresGameContext {
  contest: ContestWithDraw;
  maxSquaresPerEntry: number;
  sportEventId: string;
  match: SportEventRoundMatchStructure;
  game: SportEventRoundMatchGame;
  periods: SlotPeriods;
}

/** What claiming or clearing a box reads before its write: the Game's contest, and whether the caller may act for any entry. */
interface SquaresClaimContext extends SquaresGameContext {
  isCommissioner: boolean;
}

/** What the grid shows on top of its Game: who may hold a box, the boxes held, and the digits. */
interface SquaresBoardContext extends SquaresGameContext {
  entries: EntryName[];
  squares: ContestEntrySquare[];
  draw: ContestSquaresDraw | null;
}

const squaresErrors = {
  notSquares: (contestId: string) =>
    new CodedError('CONTEST_FORMAT_MISMATCH', `Contest ${contestId} is not a squares contest`),
  claimingClosed: () =>
    new CodedError('SQUARES_CLAIMING_CLOSED', 'Boxes can be claimed and cleared only while the contest is open, before the numbers are drawn and before the game kicks off.'),
  boxTaken: () => new CodedError('SQUARES_BOX_TAKEN', 'Someone has already claimed that box.'),
  limitReached: (limit: number) =>
    new CodedError('SQUARES_BOX_LIMIT_REACHED', `An entry can hold ${limit} ${limit === 1 ? 'box' : 'boxes'} in this contest, and this one has them all.`),
  boxNotClaimed: () => new CodedError('SQUARES_BOX_NOT_CLAIMED', 'Nobody holds that box.'),
  notYourBox: () => new CodedError('ENTRY_ACCESS_DENIED', 'Only the box\'s holder or the commissioner can do that.'),
  alreadyDrawn: () => new CodedError('SQUARES_ALREADY_DRAWN', 'The numbers have already been drawn.'),
  drawClosed: () =>
    new CodedError('SQUARES_DRAW_CLOSED', 'The numbers can be drawn only while the contest is open or live, until the first quarter\'s score is in.'),
};

/** Owns a squares contest: the grid, claiming and clearing a box, and the draw. */
export class SquaresService {
  constructor(private readonly deps: SquaresServiceDeps) {}

  /** The grid. A draft is its commissioners' alone: anyone else is told it does not exist (#117). */
  async getBoard(contestId: string, actor: SquaresActor): Promise<SquaresBoard> {
    return this.forViewer(await this.buildBoard(await this.boardContextOf(contestId, actor)), actor);
  }

  /** Claims an empty box for an entry: the caller's own, or any entry for the commissioner. */
  async claim(contestId: string, rowIndex: number, columnIndex: number, contestEntryId: string, actor: SquaresActor): Promise<SquaresBoard> {
    const context = await this.claimContextOf(contestId, actor);
    const entry = await this.deps.entries.findNameInContest(contestId, contestEntryId);
    if (!entry) throw selectionErrors.entryNotFound(contestEntryId, contestId);
    if (!context.isCommissioner && !(await this.ownsEntry(entry, actor))) {
      this.deps.logger?.warn({ action: 'squares.claim.denied', data: { contestId, contestEntryId, userId: actor.userId } }, 'Refused a box claim for another squad\'s entry');
      throw selectionErrors.entryAccessDenied();
    }
    this.assertClaimsOpen(context);
    const result = await this.deps.squares.claim({
      contestId,
      contestEntryId,
      rowIndex,
      columnIndex,
      claimedByUserId: actor.userId,
      maxSquaresPerEntry: context.maxSquaresPerEntry,
    });
    switch (result) {
      case 'taken':
        throw squaresErrors.boxTaken();
      case 'limitReached':
        throw squaresErrors.limitReached(context.maxSquaresPerEntry);
      case 'drawn':
        throw squaresErrors.claimingClosed();
      case 'claimed':
        break;
    }
    this.deps.logger?.info(
      { action: 'squares.claim.claimed', data: { contestId, contestEntryId, rowIndex, columnIndex, userId: actor.userId, forOthers: context.isCommissioner } },
      'Claimed a squares box',
    );
    const claimed = await this.undrawnBoardOf(context);
    // The claim that fills the board draws the numbers (#1760).
    const board = isBoardFull(claimed.squares.length) && isDrawOpen(claimed) ? await this.drawFilledBoard(claimed) : await this.buildBoard(claimed);
    return this.forViewer(board, actor);
  }

  /**
   * The draw the claim filling the board starts. The claim has landed, so a draw that fails here
   * does not fail it: the failure is logged and the board answered as it stands, drawn if the draw
   * was recorded before the failure; an undrawn full board is drawn by the next sweep.
   */
  private async drawFilledBoard(claimed: SquaresBoardContext): Promise<SquaresGrid> {
    try {
      return (await this.recordDraw(claimed, null)).board;
    } catch (error) {
      this.deps.logger?.error(
        { action: 'squares.autoDraw.failed', data: { contestId: claimed.contest.id, trigger: 'boardFilled', error: errorMessage(error) } },
        'Drawing a squares board\'s numbers after the claim that filled it failed',
      );
      const draw = await this.deps.squares.findDraw(claimed.contest.id);
      return this.buildBoard({ ...claimed, draw });
    }
  }

  /** Clears a claimed box: its holder's own, or any box for the commissioner. */
  async clear(contestId: string, rowIndex: number, columnIndex: number, actor: SquaresActor): Promise<SquaresBoard> {
    const context = await this.claimContextOf(contestId, actor);
    const box = await this.deps.squares.findSquareAt(contestId, rowIndex, columnIndex);
    if (!box) throw squaresErrors.boxNotClaimed();
    if (!context.isCommissioner && !(await this.ownsBox(box, actor))) {
      this.deps.logger?.warn({ action: 'squares.clear.denied', data: { contestId, rowIndex, columnIndex, userId: actor.userId } }, 'Refused clearing another squad\'s box');
      throw squaresErrors.notYourBox();
    }
    this.assertClaimsOpen(context);
    const result = await this.deps.squares.clear(box);
    if (result === 'drawn') throw squaresErrors.claimingClosed();
    if (result === 'empty') throw squaresErrors.boxNotClaimed();
    this.deps.logger?.info(
      { action: 'squares.clear.cleared', data: { contestId, contestEntryId: box.contestEntryId, rowIndex, columnIndex, userId: actor.userId } },
      'Cleared a squares box',
    );
    return this.forViewer(await this.buildBoard(await this.undrawnBoardOf(context)), actor);
  }

  /**
   * Draws the digits: 0 to 9 shuffled once for the rows and once for the columns, by one seed kept
   * so the draw can be replayed. Every entry holding a box is submitted; empty boxes stay empty
   * (design Q3.6). The route lets only the commissioner draw by hand. Final: no redraw.
   */
  async draw(contestId: string, actor: SquaresActor): Promise<SquaresBoard> {
    const context = await this.drawContextOf(contestId);
    if (context.contest.drawnAt !== undefined) throw squaresErrors.alreadyDrawn();
    if (!isDrawOpen(context)) throw squaresErrors.drawClosed();
    const { outcome, board } = await this.recordDraw(context, actor.userId);
    if (outcome === 'alreadyDrawn') throw squaresErrors.alreadyDrawn();
    return this.forViewer(board, actor);
  }

  /**
   * The automatic draw (#1760): draws the board's numbers once its Game's lock passes (#3078), or once every box is claimed (a full board whose draw at the filling
   * claim failed), unless they are drawn already. The scheduler calls it for each board its read
   * finds; the board is read again here, so a kickoff moved since, a commissioner's draw or a
   * first quarter already scored draws nothing.
   */
  async drawWhenDue(contestId: string): Promise<SquaresAutoDrawOutcome> {
    const context = await this.drawContextOf(contestId);
    if (context.contest.drawnAt !== undefined) return 'alreadyDrawn';
    if (!isDrawOpen(context)) return 'closed';
    // The numbers draw at the Game's lock (#3078), the moment claims close.
    if (!isLocked(context.game, this.now()) && !isBoardFull(await this.deps.squares.countSquares(contestId))) return 'notDue';
    return (await this.recordDraw(context, null)).outcome;
  }

  /**
   * Records the draw by whoever drew (null for the automatic draw) and sends the receipts. A draw
   * recorded first by another caller wins: this one answers alreadyDrawn with that draw's board and
   * sends nothing, so the receipts go out once per board however it was drawn.
   */
  private async recordDraw(context: SquaresGameContext, drawnByUserId: string | null): Promise<{ outcome: 'drawn' | 'alreadyDrawn'; board: SquaresGrid }> {
    const contestId = context.contest.id;
    const seed = this.deps.drawSeed?.() ?? randomBytes(16).toString('hex');
    const digits = Array.from({ length: SQUARES_GRID_SIZE }, (_, digit) => String(digit));
    const draw: ContestSquaresDraw = {
      contestId,
      seed,
      rowDigits: seededShuffle([...digits], `${seed}:rows`).map(Number),
      columnDigits: seededShuffle([...digits], `${seed}:columns`).map(Number),
      drawnByUserId,
      drawnAt: this.now(),
    };
    const drawnBoxes = await this.deps.squares.recordDraw(draw);
    if (drawnBoxes === 'alreadyDrawn') {
      const [grid, stored] = await Promise.all([this.gridOf(contestId), this.deps.squares.findDraw(contestId)]);
      return { outcome: 'alreadyDrawn', board: await this.buildBoard({ ...context, ...grid, draw: stored }) };
    }
    this.deps.logger?.info(
      { action: 'squares.draw.drawn', data: { contestId, boxCount: drawnBoxes.length, userId: drawnByUserId, automatic: drawnByUserId === null } },
      'Drew a squares contest\'s numbers',
    );
    // The draw read the boxes under the contest lock, so every box claimed or cleared before it is
    // in them; the entries are read after it, with their teams' names, which the receipts carry. The
    // rest is as loaded (#1201).
    const entries = await this.deps.entriesWithSquads.findNamesByContestWithSquad(contestId);
    const board = await this.buildBoard({ ...context, squares: drawnBoxes, entries, draw });
    await this.deps.receipts?.squaresDrawn({ board, entries, sportEventId: context.sportEventId });
    return { outcome: 'drawn', board };
  }

  /**
   * What the grid reads: the contest and its Game, the entries, the boxes and the digits. A draft
   * is its commissioners' alone (#117).
   * Don't use for: an action on the board (`claimContextOf`, `drawContextOf`).
   */
  private async boardContextOf(contestId: string, actor: SquaresActor): Promise<SquaresBoardContext> {
    const contest = await this.squaresContestOf(contestId);
    if (!isContestVisibleToMembers(contest) && !(await this.isCommissioner(contest, actor))) throw selectionErrors.contestNotFound(contestId);
    const [played, grid, draw] = await Promise.all([this.gameContextOf(contest), this.gridOf(contestId), this.deps.squares.findDraw(contestId)]);
    return { ...played, ...grid, draw };
  }

  /**
   * What claiming or clearing a box checks before its write: the contest and its Game, and whether
   * the caller may act for any entry. A draft is its commissioners' alone (#117). No other entry's
   * box is read.
   * Don't use for: showing the board (`boardContextOf`).
   */
  private async claimContextOf(contestId: string, actor: SquaresActor): Promise<SquaresClaimContext> {
    const contest = await this.squaresContestOf(contestId);
    const isCommissioner = await this.isCommissioner(contest, actor);
    if (!isContestVisibleToMembers(contest) && !isCommissioner) throw selectionErrors.contestNotFound(contestId);
    return { ...await this.gameContextOf(contest), isCommissioner };
  }

  /**
   * What drawing the numbers checks: the contest, whether it is drawn, and its Game. It asks no
   * one's rights: the draw's route admits the league's commissioners alone, and the automatic draw
   * acts for no one.
   * Don't use for: a member's action (`claimContextOf`).
   */
  private async drawContextOf(contestId: string): Promise<SquaresGameContext> {
    return this.gameContextOf(await this.squaresContestOf(contestId));
  }

  /** The contest, refused when there is none or it is not squares. */
  private async squaresContestOf(contestId: string): Promise<ContestWithDraw> {
    const contest = await this.deps.contests.findWithDrawById(contestId);
    if (!contest) throw selectionErrors.contestNotFound(contestId);
    if (contest.contestType !== ContestType.SQUARES) throw squaresErrors.notSquares(contestId);
    return contest;
  }

  /** The contest with its box limit, its one Game and the periods it is played in, a 500 when any is missing. */
  private async gameContextOf(contest: ContestWithDraw): Promise<SquaresGameContext> {
    const contestId = contest.id;
    const sportEventId = startingSlotOf(contest)?.sportEventId ?? null;
    if (sportEventId === null) throw selectionErrors.contestHasNoEvent(contestId);
    const [rules, matched] = await Promise.all([
      this.deps.configurations.findRulesByContest(contestId),
      // The grid's one Game and its match's shape, not its event's every match (#1201, #2019).
      contest.squaresGame === undefined ? Promise.resolve(null) : this.deps.gameResults.gameResult(contest.squaresGame.sportEventRoundMatchGameId),
    ]);
    const played = matched?.match.sportEventId === sportEventId ? matched : null;
    const periods = played?.match.slot.periods ?? null;
    if (!played || rules?.contestType !== ContestType.SQUARES || periods === null) {
      this.deps.logger?.error({ action: 'squares.context.invalid', data: { contestId, hasGame: played !== null, hasRules: rules?.contestType === ContestType.SQUARES } }, 'A squares contest is missing its Game, its rules or its slot\'s periods');
      throw selectionErrors.selectionConfigBroken(contestId);
    }
    return { contest, maxSquaresPerEntry: rules.maxSquaresPerEntry, sportEventId, match: played.match, game: played.game, periods };
  }

  private async buildBoard(context: SquaresBoardContext): Promise<SquaresGrid> {
    const { contest, match, game, entries, squares, draw } = context;
    const nameOf = new Map(entries.map((entry) => [entry.id, entry.name]));
    const settled = contest.status === ContestStatus.COMPLETED;
    const moments = squaresScoringMoments(game, context.periods.count);
    const [winners, standings, teams] = await Promise.all([
      settled
        ? this.deps.squares.findWinners(contest.id)
        : Promise.resolve(draw ? squaresWinners(draw, moments, squares) : []),
      settled ? this.deps.standings.findByContest(contest.id) : Promise.resolve([]),
      this.findTeamNames(match),
    ]);
    // A frozen winner shows its moment's score as the Game has it now (#2019).
    const momentOf = (winner: SquaresMoment) => moments.find((moment) => moment.isFinal === winner.isFinal && moment.periodNumber === winner.periodNumber);
    const scoreLines = squaresScoreLines(game, context.periods.count);
    const positionOf = new Map(standings.map((standing) => [standing.contestEntryId, standing]));
    const now = this.now();
    const claimsOpen = this.areClaimsOpen(context, draw !== null, now);
    const boardEntries = entries.map((entry) => {
      const boxCount = squares.filter((square) => square.contestEntryId === entry.id).length;
      return {
        contestEntryId: entry.id,
        entryName: entry.name,
        squadId: entry.squadId,
        boxCount,
        claimRefusal: claimRefusalOf(claimsOpen, boxCount, context.maxSquaresPerEntry),
        displayPosition: positionOf.get(entry.id)?.displayPosition ?? null,
        position: positionOf.get(entry.id)?.position ?? Number.MAX_SAFE_INTEGER,
      };
    });
    boardEntries.sort((left, right) => left.position - right.position || left.entryName.localeCompare(right.entryName));
    return {
      contest,
      maxSquaresPerEntry: context.maxSquaresPerEntry,
      periods: context.periods,
      match,
      game,
      scoreLines,
      liveBox: squaresLiveBox(draw, scoreLines),
      rowTeamName: teams.row,
      columnTeamName: teams.column,
      claimsOpen,
      drawOpen: draw === null && isDrawOpen(context),
      boxes: squares.map((square) => ({
        rowIndex: square.rowIndex,
        columnIndex: square.columnIndex,
        contestEntryId: square.contestEntryId,
        entryName: nameOf.get(square.contestEntryId) ?? '',
      })),
      digits: draw,
      scoringMoments: squaresMomentsOf(context.periods.count),
      winners: winners.map((winner) => ({
        periodNumber: winner.periodNumber,
        isFinal: winner.isFinal,
        rowScore: momentOf(winner)?.row ?? null,
        columnScore: momentOf(winner)?.column ?? null,
        rowIndex: winner.rowIndex,
        columnIndex: winner.columnIndex,
        contestEntryId: winner.contestEntryId,
        entryName: winner.contestEntryId === null ? null : nameOf.get(winner.contestEntryId) ?? null,
      })),
      entries: boardEntries.map(({ position: _position, ...entry }) => entry),
      times: squaresCheckTimesOf({
        contestStatus: contest.status,
        closesAt: game.locksAt,
        settled,
        isDrawn: draw !== null,
        kickoff: gameKickoffOf(game, match),
      }, now),
    };
  }

  /**
   * The grid as its viewer is answered it: with the entry they claim for until they choose another.
   * Their squad's first entry in the contest; with none, the grid's first for a commissioner, who
   * may claim for any, and none for anyone else.
   */
  private async forViewer(board: SquaresGrid, actor: SquaresActor): Promise<SquaresBoard> {
    const seat = await this.deps.squadMemberships.findByLeagueAndUser(board.contest.leagueId, actor.userId);
    const own = isActiveSquadMembership(seat)
      ? (await this.deps.entries.findIdsByContestAndSquad(board.contest.id, seat.squadId)).at(0)
      : undefined;
    const fallback = own === undefined && await this.isCommissioner(board.contest, actor) ? board.entries.at(0)?.contestEntryId : undefined;
    return { ...board, claimOpensOnEntryId: own ?? fallback ?? null };
  }

  /** The match's two teams' names, side 1's down the side and side 2's across the top, from their two field rows alone (#1201). */
  private async findTeamNames(game: SportEventRoundMatchStructure): Promise<{ row: string | null; column: string | null }> {
    const field = await this.deps.field.findByIds(matchParticipantIds(game));
    const fieldRowOn = (sideNumber: number) => field.find((row) => row.id === sideParticipantId(game, sideNumber));
    const [row, column] = [fieldRowOn(1), fieldRowOn(2)];
    const participants = await this.deps.participants.findByIds([row, column].flatMap((each) => each ? [each.participantId] : []));
    const nameOf = (participantId?: string) => participants.find((participant) => participant.id === participantId)?.name ?? null;
    return { row: nameOf(row?.participantId), column: nameOf(column?.participantId) };
  }

  /** The board after a claim or a clear, which the lock makes only before the draw: the grid as it now stands, over the contest and Game as loaded. */
  private async undrawnBoardOf(context: SquaresGameContext): Promise<SquaresBoardContext> {
    return { ...context, ...await this.gridOf(context.contest.id), draw: null };
  }

  /** The contest's claimed boxes, and the entries that may hold them. */
  private async gridOf(contestId: string): Promise<Pick<SquaresBoardContext, 'squares' | 'entries'>> {
    const [squares, entries] = await Promise.all([this.deps.squares.findSquares(contestId), this.deps.entries.findNamesByContest(contestId)]);
    return { squares, entries };
  }

  private areClaimsOpen(context: Pick<SquaresGameContext, 'contest' | 'game'>, isDrawn: boolean, now: Date): boolean {
    // An inactive league's board takes no claims (#2692).
    return context.contest.status === ContestStatus.OPEN
      && !isLeagueReadOnly({ status: context.contest.leagueStatus })
      && !isDrawn
      // Claims close at the Game's lock (#3078); a Game with no lock yet takes none.
      && context.game.locksAt !== null
      && !isLocked(context.game, now);
  }

  private assertClaimsOpen(context: SquaresClaimContext): void {
    const isDrawn = context.contest.drawnAt !== undefined;
    if (!this.areClaimsOpen(context, isDrawn, this.now())) {
      this.deps.logger?.warn({ action: 'squares.claims.closed', data: { contestId: context.contest.id, status: context.contest.status, drawn: isDrawn } }, 'Refused a box change once claiming closed');
      throw squaresErrors.claimingClosed();
    }
  }

  /** Whether the actor is an active member of the entry's squad. */
  private async ownsEntry(entry: Pick<EntryName, 'squadId'>, actor: SquaresActor): Promise<boolean> {
    return isActiveSquadMembership(await this.deps.squadMemberships.findBySquadAndUser(entry.squadId, actor.userId));
  }

  /** Whether the actor is an active member of the squad whose entry holds the box. */
  private async ownsBox(box: ContestEntrySquare, actor: SquaresActor): Promise<boolean> {
    const entry = await this.deps.entries.findNameInContest(box.contestId, box.contestEntryId);
    return entry !== null && this.ownsEntry(entry, actor);
  }

  /** An active commissioner of the contest's league, or a root admin, who may act for anyone. */
  private async isCommissioner(contest: ContestRow, actor: SquaresActor): Promise<boolean> {
    if (actor.isRootAdmin) return true;
    return managesLeague(actor, await this.deps.memberships.findByLeagueAndUser(contest.leagueId, actor.userId));
  }

  private now(): Date {
    return this.deps.now();
  }
}

/**
 * Why an entry holding `boxCount` boxes cannot claim another now, as the code the claim refuses with:
 * the claim checks the same two rules in the same order. Null while it can.
 */
function claimRefusalOf(claimsOpen: boolean, boxCount: number, maxSquaresPerEntry: number): SquaresBoardEntry['claimRefusal'] {
  if (!claimsOpen) return 'SQUARES_CLAIMING_CLOSED';
  return hasRoomForSquare(boxCount, maxSquaresPerEntry) ? null : 'SQUARES_BOX_LIMIT_REACHED';
}

/** Whether a board with this many claimed boxes has every box of the grid claimed. */
function isBoardFull(claimedCount: number): boolean {
  return claimedCount === SQUARES_BOX_COUNT;
}

/**
 * Whether the digits can still be drawn: the contest is OPEN or live, and the first period's score
 * is not in (nor the Game over or cancelled). Claimed or not, the draw does not wait for kickoff.
 */
function isDrawOpen(context: Pick<SquaresGameContext, 'contest' | 'game' | 'periods'>): boolean {
  const { contest, game, periods } = context;
  if (!doesContestTakePicks(contest.status)) return false;
  if (isMatchDecided(game.status)) return false;
  return !squaresScoringMoments(game, periods.count).some((moment) => moment.periodNumber === 1);
}
