import { formText } from '@/features/shared/ui';
import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import { formatTiebreakerGuess } from '@poolmaster/contract';
import type { ContestTiebreakerDto } from '@/lib/api';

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

/** The range a guess must fall in, as the API sends it on the contest's tiebreaker. */
export type TiebreakerRange = Pick<ContestTiebreakerDto, 'min' | 'max'>;

/**
 * A tiebreaker guess as typed: a whole number within the contest's range (#2018), or null. The
 * range is the API's; the page holds none of its own.
 */
export function parseTiebreakerGuess(text: string, range: TiebreakerRange): number | null {
  const trimmed = formText().parse(text);
  if (!/^-?\d+$/.test(trimmed)) {
    return null;
  }
  const value = Number(trimmed);
  return value >= range.min && value <= range.max ? value : null;
}

/**
 * A roster entry's tiebreaker as its select offers it (#2018): the question named by the
 * tiebreaker's kind, and every guess the contest's range takes, highest first. Null when the
 * contest has no tiebreaker, and its entries submit without one.
 */
export function entryTiebreakerUi(tiebreaker: ContestTiebreakerDto | null | undefined): EntryTiebreakerUi | null {
  if (!tiebreaker) return null;
  const label = enumLabel('TiebreakerKind', tiebreaker.kind);
  const format = (value: number) => formatTiebreakerGuess(tiebreaker.kind, value);
  return {
    label,
    placeholder: displayString('page.contests.tiebreakerSelectGuess'),
    options: Array.from({ length: tiebreaker.max - tiebreaker.min + 1 }, (_, index) => tiebreaker.max - index),
    format,
    describe: (value) => displayString('page.contests.tiebreakerDescribe', { label, value: format(value) }),
  };
}
