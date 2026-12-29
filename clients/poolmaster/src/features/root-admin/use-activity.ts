import { keepPreviousData, useQuery, type QueryKey } from '@tanstack/react-query';
import type { ColumnFiltersState } from '@tanstack/react-table';
import { useCallback, useState } from 'react';
import { BackgroundJobStatus, type ActivityView } from '@poolmaster/contract';
import { listActivityOptions, listActivityQueryKey, type ActivityJobDto } from '@/lib/api';
import { plural } from '@/lib/plural';
import { activityReading, type ActivityReading } from './activity-window';

/** What an Activity grid shows: every job, one sport league's, or one event's. */
export type ActivityScope = { sportLeagueId: string } | { sportEventId: string } | null;

/** Every Activity read, of every scope and window: what a queued or retried job makes stale. */
export function activityReads(): QueryKey[] {
  return [listActivityQueryKey()];
}

/**
 * The jobs one Activity grid shows (#1887): read for the window its Started filter covers, so
 * widening the filter reads further back. The page holding the grid reads the same jobs for its
 * header's counts, and says whether the grid is `open`. The jobs are read when the grid opens, after
 * the admin queues or retries one, and when they come back to the browser tab: nothing repeats on a
 * timer. On a grid left open, "Past 1 day" still reads from the day before it was chosen, so the
 * counts over the jobs read then cover a little more than the rows the grid lists. No paging: the window bounds the read.
 */
export function useActivity(scope: ActivityScope, { open = true }: { open?: boolean } = {}) {
  // Unset until the grid's first render reports its filters, which may come from the link.
  const [reading, setReading] = useState<ActivityReading | null>(null);
  const onFiltersChange = useCallback((filters: ColumnFiltersState) => {
    setReading((current) => activityReading(current, filters));
  }, []);
  // Closing the grid forgets its window, so opening it again reads once, for the filters it then reports.
  if (!open && reading !== null) setReading(null);
  // Unset until the admin picks one: the API answers its default view, and says which it was.
  const [view, setView] = useState<ActivityView | null>(null);

  const query = useQuery({
    ...listActivityOptions({
      query: {
        ...scope,
        from: reading?.window.from,
        ...(reading?.window.to ? { to: reading.window.to } : {}),
        ...(view === null ? {} : { view }),
      },
    }),
    // Every query value is optional, so the read waits by `enabled` until the grid reports its window.
    enabled: reading !== null,
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: true,
    retry: false,
  });

  return { scope, query, onFiltersChange, setView };
}

export type ActivityState = ReturnType<typeof useActivity>;

/** How many of the jobs read failed. */
export function failedJobCount(jobs: readonly Pick<ActivityJobDto, 'status'>[]): number {
  return jobs.filter((job) => job.status === BackgroundJobStatus.FAILED).length;
}

/** The header's count line, such as "412 jobs · 2 failed · 1 running", over the jobs read. */
export function activityCountLine(jobs: readonly ActivityJobDto[]): string {
  const failed = failedJobCount(jobs);
  const running = jobs.filter((job) => job.status === BackgroundJobStatus.RUNNING).length;
  return [plural(jobs.length, 'job'), failed > 0 ? `${String(failed)} failed` : null, running > 0 ? `${String(running)} running` : null]
    .filter(Boolean)
    .join(' · ');
}
