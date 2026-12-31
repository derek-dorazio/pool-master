/**
 * What a scoring family contributes to the shared contest screens (#606). An entry's lineup is laid
 * out the same in every sport; the columns after a pick's total, their cells, the pick totals and
 * any footnote are the family's. A family answers in data, so one markup renders every family.
 */

import type { KnockoutStanding, Sport } from '@poolmaster/contract';

/** One of the family's columns after the total. */
export interface LeaderboardDetailColumn {
  /** Unique within the board; the React key. */
  key: string;
  /** The column header as shown. */
  label: string;
  /** Selector for the header cell, when automation needs one. */
  testId?: string;
  /** The CSS grid track the column takes. */
  width: string;
}

/** One cell under a detail column, in the same order as the columns. */
export interface LeaderboardDetailCell {
  key: string;
  testId: string;
  /** Already formatted. Null renders as a dash. */
  text: string | null;
  /**
   * Set when the participant did not play this cell's part of the event and it counts at a
   * fixed value instead: the cell is set apart, and the explanation is named for a screen reader.
   * The board's footnote explains it on screen.
   */
  unplayed?: { ariaLabel: string };
  /**
   * What the cell's score was made of (a team's games in the round), shown in a small
   * popover when the score is hovered, tapped or pressed. Absent where the cell has none.
   */
  peek?: { title: string; facts: Array<{ label: string; value: string }> };
  /** Set where the cell is a knockout team's standing, drawn as a badge with the round it went out in. */
  standing?: { value: KnockoutStanding; sport: Sport; detail?: string };
}

/** A note under the board that explains something the family's cells show. */
export interface LeaderboardFootnote {
  testId: string;
  text: string;
}

/** The family's part of one pick's row. */
export interface LeaderboardPickDetail {
  /** The pick's score in this contest, formatted; what the entry's total sums. Null while unscored. */
  total: string | null;
  detailCells: LeaderboardDetailCell[];
  /**
   * A line under the participant's name: a team's latest result. Absent for a family that has none, and before the event has any.
   */
  statLine?: string;
}

/** One participant row of a lineup. Every score is already formatted; null renders as a dash. */
export interface LeaderboardPickRow extends LeaderboardPickDetail {
  pickId: string;
  /** The participant's own position in the event (T5 for ties), not the entry's. */
  position: string | null;
  participantName: string;
  /** The worst `M - N` scored picks: present on the page, struck through, out of the total. */
  isDropped: boolean;
}

/**
 * The prediction an entry makes to break a tie (#606): what it asks for, the values on offer and
 * how one reads. A family with no prediction to make has none, and its entries submit without one.
 */
export interface EntryTiebreakerUi {
  /** The question, as the field's label: "Winning Score Relative to Par". */
  label: string;
  /** The empty choice: "Select score". */
  placeholder: string;
  /** The values an entry may choose, in the order offered. */
  options: readonly number[];
  /** How one value reads: "-12", "E". */
  format: (value: number) => string;
  /** A saved prediction in a sentence: "Winning score relative to par: -12". */
  describe: (value: number) => string;
}

/** How a lineup reads its rounds and kick-offs, for a family that describes a team's games (#1748). */
export interface LeaderboardContext {
  /** A round as the event's bracket screens name it: "Sweet 16". */
  roundName: (roundNumber: number) => string;
  /** A game's start as the viewer reads it. */
  formatStart: (startsAt: string) => string;
}
