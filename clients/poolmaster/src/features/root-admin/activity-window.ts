import type { ColumnFiltersState } from '@tanstack/react-table';
import { isSpanToNow, type DataGridFilter } from '@/features/shared/ui';

/** The Started column's id: its filter decides the window the grid asks the server for. */
export const ACTIVITY_STARTED_COLUMN = 'started';

/** Finished jobs are kept this long, so a grid with no Started filter asks for all of them. */
const JOBS_KEPT_DAYS = 30;
const DAY_MS = 24 * 60 * 60_000;

/** The queue-time window to read: from the Started filter's first instant, or every job kept. */
export type ActivityWindow = { from: string; to: string | null };

/** The window a grid's filters call for: its Started filter's span (open-ended for Past N), else every job kept. */
export function activityWindow(filters: ColumnFiltersState, now: number = Date.now()): ActivityWindow {
  const started = filters.find((filter) => filter.id === ACTIVITY_STARTED_COLUMN)?.value as DataGridFilter | undefined;
  const span = started?.kind === 'date' ? started : null;
  // A Past span reads up to now each time, so it asks for no end.
  const to = span === null || isSpanToNow(span.span) ? null : span.to;
  return {
    from: new Date(span?.from ?? now - JOBS_KEPT_DAYS * DAY_MS).toISOString(),
    to: to === null ? null : new Date(to).toISOString(),
  };
}
