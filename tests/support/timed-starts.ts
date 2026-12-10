import { StartPrecision, type StartWithPrecision } from '@poolmaster/shared/domain';

/** A start a feed sent with its time of day (#3068): what most test games carry. */
export function timed(at: Date): StartWithPrecision {
  return { at, precision: StartPrecision.DATE_TIME };
}

/** A start a feed sent as a day only (#3068): the game is missing its time. */
export function dateOnly(at: Date): StartWithPrecision {
  return { at, precision: StartPrecision.DATE };
}

/** The precision a test row's start is written with: a dated row is timed, an undated one has none. */
export function timedPrecisionOf(scheduledDate: Date | null): StartPrecision | null {
  return scheduledDate === null ? null : StartPrecision.DATE_TIME;
}
