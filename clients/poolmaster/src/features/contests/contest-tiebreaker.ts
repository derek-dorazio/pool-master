import { formText } from '@/features/shared/ui/form-text';
import { enumLabel, displayString } from '@poolmaster/shared/display-strings';
import { formatTiebreakerGuess } from '@poolmaster/shared/domain';
import type { ContestTiebreakerDto } from '@/lib/api';
import type { EntryTiebreakerUi } from './scoring-family-ui/types';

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
