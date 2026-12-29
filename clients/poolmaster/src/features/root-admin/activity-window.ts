import type { ColumnFiltersState } from '@tanstack/react-table';
import { isSpanToNow, type DataGridFilter } from '@/features/shared/ui';

/** The Started column's id: its filter decides the window the grid asks the server for. */
export const ACTIVITY_STARTED_COLUMN = 'started';

/** Finished jobs are kept this long, so a grid with no Started filter asks for all of them. */
const JOBS_KEPT_DAYS = 30;
const DAY_MS = 24 * 60 * 60_000;

/** The queue-time window to read: from the Started filter's first instant, or every job kept. */
type ActivityWindow = { from: string; to: string | null };

type DateGridFilter = Extract<DataGridFilter, { kind: 'date' }>;

function startedFilter(filters: ColumnFiltersState): DateGridFilter | null {
  const started = filters.find((filter) => filter.id === ACTIVITY_STARTED_COLUMN)?.value as DataGridFilter | undefined;
  return started?.kind === 'date' ? started : null;
}

/** What an Activity grid reads: the span its Started filter names (null for none), and the window that was when it was chosen. */
export type ActivityReading = { span: DateGridFilter['span'] | null; window: ActivityWindow };

/**
 * What to read once a grid reports its filters. The grid resolves a "Past 1 day" again each minute
 * to narrow what it shows, and reports it with the same span: that is the clock moving, not the
 * admin asking, so the window read is kept and nothing is read again. A calendar span ("Today",
 * "Week to date") is another window only once its day, week, month or year has turned.
 */
export function activityReading(current: ActivityReading | null, filters: ColumnFiltersState, now: number = Date.now()): ActivityReading {
  const span = startedFilter(filters)?.span ?? null;
  if (current !== null && current.span === span && span?.kind !== 'calendar') return current;
  const window = activityWindow(filters, now);
  return current?.window.from === window.from && current.window.to === window.to ? current : { span, window };
}

/** The window a grid's filters call for: its Started filter's span (open-ended for Past N), else every job kept. */
function activityWindow(filters: ColumnFiltersState, now: number): ActivityWindow {
  const span = startedFilter(filters);
  // A span up to now ("Past 1 day", "Week to date") reads up to now each time, so it asks for no end.
  const to = span === null || isSpanToNow(span.span) ? null : span.to;
  return {
    from: new Date(span?.from ?? now - JOBS_KEPT_DAYS * DAY_MS).toISOString(),
    to: to === null ? null : new Date(to).toISOString(),
  };
}
