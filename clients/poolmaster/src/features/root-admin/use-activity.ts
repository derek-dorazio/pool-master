import { keepPreviousData, useQuery, type QueryKey } from '@tanstack/react-query';
import type { ColumnFiltersState } from '@tanstack/react-table';
import { useCallback, useState } from 'react';
import { BackgroundJobStatus } from '@poolmaster/shared/domain';
import { listActivityOptions, listActivityQueryKey, type ActivityJobDto, type ListActivityResponse } from '@/lib/api';
import { plural } from '@/lib/plural';
import { activityWindow, type ActivityWindow } from './activity-window';

/** What an Activity grid shows: every job, one sport league's, or one event's. */
export type ActivityScope = { sportLeagueId: string } | { sportEventId: string } | null;

/** Every Activity read, of every scope and window: what a queued or retried job makes stale. */
export function activityReads(): QueryKey[] {
  return [listActivityQueryKey()];
}

/** How often an open grid reads again, well inside the read's limit of 60 a minute. */
const REFRESH_MS = 30_000;

/**
 * The jobs one Activity grid shows (#1887): read for the window its Started filter covers, so
 * widening the filter reads further back, and read again every 30 seconds. The page holding the
 * grid reads the same jobs for its header's counts. No paging: the window bounds the read.
 */
export function useActivity(scope: ActivityScope, { poll = true }: { poll?: boolean } = {}) {
  // Unset until the grid's first render reports its filters, which may come from the link.
  const [readWindow, setReadWindow] = useState<ActivityWindow | null>(null);
  const onFiltersChange = useCallback((filters: ColumnFiltersState) => {
    const next = activityWindow(filters);
    setReadWindow((current) => (current?.from === next.from && current.to === next.to ? current : next));
  }, []);

  const query = useQuery({
    ...listActivityOptions({
      query: {
        ...scope,
        from: readWindow?.from,
        ...(readWindow?.to ? { to: readWindow.to } : {}),
      },
    }),
    // Every query value is optional, so the read waits by `enabled` until the grid reports its window.
    enabled: readWindow !== null,
    select: (answer: ListActivityResponse) => answer.jobs,
    placeholderData: keepPreviousData,
    // A page holding the read for a tab that is not open stops re-reading until it is again.
    refetchInterval: poll ? REFRESH_MS : false,
    retry: false,
  });

  return { scope, query, onFiltersChange };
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
