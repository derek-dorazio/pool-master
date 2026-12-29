/**
 * What a kept board holds beside the rows it answers (#4096): the picks behind them while they are
 * scored live, so opening one entry's row (`ContestEntryStandingService`) is a slice of the board
 * already kept and never works one out. Kept with its board in `LeaderboardCache`, under the same
 * key, and shared by every viewer: a pick whose game has not kicked off is here marked not
 * `revealed`, and who may see it is the opener's question, asked of each request.
 *
 * Don't use for: a settled slot, whose picks' results are saved rows.
 */
import type { LeaderboardKind, PickOutcome } from '@poolmaster/shared/domain';
import type { PickEmBoardGameRow } from '../../mappers/pick-em-leaderboard.mapper';
import type { BracketGames } from './bracket-standings';
import type { ShownBracketPick } from './bracket-sheet';

/** One pick of a pick'em week being played, scored with its board. */
export interface LivePickEmPick {
  sportEventRoundMatchId: string;
  sportEventParticipantId: string;
  confidence: number | null;
  outcome: PickOutcome;
  /** What it earned; null while PENDING. */
  points: number | null;
  /** Whether its game has kicked off, so every member may see it. The board is computed again at each kickoff. */
  revealed: boolean;
}

/** A pick'em week being played. */
export interface LivePickEmWeek {
  games: ReadonlyMap<string, PickEmBoardGameRow>;
  /** Each entry's picks that count, in game order, by entry id; an entry that did not submit the week has none. */
  picksByEntry: ReadonlyMap<string, readonly LivePickEmPick[]>;
  /** Whether the week's tiebreaker game has kicked off, so every member may see the guesses. */
  tiebreakerRevealed: boolean;
}

/** A bracket being played: its games once, and each submitted entry's standing picks as scored. */
export interface LiveBracket {
  bracket: BracketGames;
  picksByEntry: ReadonlyMap<string, readonly ShownBracketPick[]>;
}

/** What each kind of board keeps beside its rows. A lineup's and a survivor's picks are on the board itself. */
export interface BoardDetails {
  [LeaderboardKind.ROSTER]: null;
  /** Null for a settled bracket, whose picks are saved rows. */
  [LeaderboardKind.BRACKET]: LiveBracket | null;
  /** The weeks being played, by covered slot. */
  [LeaderboardKind.PICK_EM]: ReadonlyMap<string, LivePickEmWeek>;
  [LeaderboardKind.SURVIVOR]: null;
}
