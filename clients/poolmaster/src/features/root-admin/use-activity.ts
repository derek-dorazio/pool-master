import { keepPreviousData, useQuery, type QueryKey } from '@tanstack/react-query';
import { useState } from 'react';
import { BackgroundJobStatus, type ActivityView, type ActivityWindow } from '@poolmaster/contract';
import { listActivityOptions, listActivityQueryKey, type ActivityJobDto } from '@/lib/api';

/** What an Activity grid shows: every job, one sport league's, or one event's. */
export type ActivityScope = { sportLeagueId: string } | { sportEventId: string } | null;

/** Every Activity read, of every scope and window: what a queued or retried job makes stale. */
export function activityReads(): QueryKey[] {
  return [listActivityQueryKey()];
}

/**
 * The jobs one Activity grid shows (#1887), for the window and the view the admin picked: until they
 * pick, the API answers its defaults and says which they were. The page holding the grid reads the
 * same jobs for its header's counts, and says whether the grid is `open`. The jobs are read when the
 * grid opens, after the admin queues or retries one, and when they come back to the browser tab:
 * nothing repeats on a timer. No paging: the window bounds the read.
 */
export function useActivity(scope: ActivityScope, { open = true }: { open?: boolean } = {}) {
  const [view, setView] = useState<ActivityView | null>(null);
  const [window, setWindow] = useState<ActivityWindow | null>(null);

  const query = useQuery({
    ...listActivityOptions({
      query: {
        ...scope,
        ...(window === null ? {} : { window }),
        ...(view === null ? {} : { view }),
      },
    }),
    enabled: open,
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: true,
    retry: false,
  });

  return { scope, query, setView, setWindow };
}

export type ActivityState = ReturnType<typeof useActivity>;

/** The header's line, such as "2 failed · 1 running", over the jobs read; the grid counts the jobs. */
export function activityCountLine(jobs: readonly ActivityJobDto[]): string {
  const failed = jobs.filter((job) => job.status === BackgroundJobStatus.FAILED).length;
  const running = jobs.filter((job) => job.status === BackgroundJobStatus.RUNNING).length;
  return [failed > 0 ? `${String(failed)} failed` : null, running > 0 ? `${String(running)} running` : null]
    .filter(Boolean)
    .join(' · ');
}
