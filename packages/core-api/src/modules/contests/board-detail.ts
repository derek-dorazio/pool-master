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
import type { PickedParticipant, RosterPicks } from '../../mappers/contest-entry-standing.mapper';
import type { ShownBracketPick } from './bracket-sheet';
import type { ParticipantScoreDetail } from './contest-leaderboard-calculator';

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

/** One pick of a lineup, scored: what the entry's total sums. */
export interface LineupPickScore {
  pickId: string;
  sportEventParticipantId: string;
  isDropped: boolean;
  /** The score as the contest's scoring definition shows it; null while unscored. */
  totalText: string | null;
  detail: ParticipantScoreDetail;
}

/** The lineups of the event a board shows, as scored with it: opening an entry's row slices these. */
export interface LiveLineups {
  /** The event's field, by its rows' ids: whom a pick, or a pick's opponent, is. */
  field: ReadonlyMap<string, PickedParticipant & { shortName: string | null }>;
  upsetBonus: boolean;
  unplayedRoundToParText: string | null;
  /** By entry id, every entry on the board. */
  lineupsByEntry: ReadonlyMap<string, {
    /** The entry's own place and total in the event; null when it has none there. */
    slotResult: { displayPosition: string | null; totalText: string | null } | null;
    picks: readonly LineupPickScore[];
    picksOutsideField: RosterPicks['picksOutsideField'];
  }>;
}

/** What each kind of board keeps beside its rows. A survivor's picks are on the board itself. */
export interface BoardDetails {
  [LeaderboardKind.ROSTER]: LiveLineups;
  /** Null for a settled bracket, whose picks are saved rows. */
  [LeaderboardKind.BRACKET]: LiveBracket | null;
  /** The weeks being played, by covered slot. */
  [LeaderboardKind.PICK_EM]: ReadonlyMap<string, LivePickEmWeek>;
  [LeaderboardKind.SURVIVOR]: null;
}
