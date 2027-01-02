import { formText } from '@/features/shared/ui';
import type { ContestTiebreakerDto } from '@/lib/api';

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
