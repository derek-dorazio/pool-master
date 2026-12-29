import { displayString } from '@poolmaster/contract/display-strings';
import type { ContestSummaryDto } from '@/lib/api';
import { CheckList, ErrorState, LoadingState, refetchFailed } from '@/features/shared/ui';
import { eventOfFirstSlot } from './contest-events';
import { getContestReadinessChecks } from './contest-readiness';
import { OpenContestDialog } from './open-contest-action';
import { useContestQuery } from './use-contest-query';
import { useContestEventQuery } from './use-contest-schedule';
import { useManagedContestQuery } from './use-managed-contest-query';

/**
 * "Open to league" from a contest's "⋯" in the contests list (#1648): the same question as the
 * contest's own page, with the page's readiness checks under it, and Open held until they pass.
 * The list's row names no event (#3980), so once it opens the dialog reads the contest whole, its
 * first event and the contest's own readiness (`openBlockedBy`, #2015). Nothing is read while it
 * is closed. The server's own checks still have the last word.
 */
export function OpenContestFromListDialog({
  contest,
  onOpenChange,
  open,
}: {
  contest: Pick<ContestSummaryDto, 'id' | 'leagueId' | 'locksAt' | 'name'>;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const contestQuery = useContestQuery(open ? contest.id : '');
  const eventQuery = useContestEventQuery((contestQuery.data ? eventOfFirstSlot(contestQuery.data)?.sportEventId : undefined) ?? '');
  const managedQuery = useManagedContestQuery(open ? contest.leagueId : undefined, contest.id);

  const isLoading = contestQuery.isLoading || eventQuery.isLoading || managedQuery.isLoading;
  const isError = contestQuery.isError || eventQuery.isError || managedQuery.isError;
  const checks = eventQuery.data && managedQuery.data && !isLoading && !isError
    ? getContestReadinessChecks(eventQuery.data, { openBlockedBy: managedQuery.data.openBlockedBy, locksAt: contest.locksAt }, new Date())
    : null;

  return (
    <OpenContestDialog
      contestId={contest.id}
      contestName={contest.name}
      // While the checks load, or until every one passes, there is nothing to open yet. If they
      // can't be read, the commissioner may still try: the server says why it refuses.
      isConfirmDisabled={isLoading || (checks !== null && !checks.every((check) => check.isMet))}
      leagueId={contest.leagueId}
      onOpenChange={onOpenChange}
      open={open}
    >
      {isLoading ? (
        <LoadingState body={displayString('page.contests.openChecking')} size="plain" testId="contest-open-readiness-loading" />
      ) : isError ? (
        <ErrorState
          body={displayString('page.contests.openCheckFailed')}
          onRetry={refetchFailed(contestQuery, eventQuery, managedQuery)}
          size="plain"
          testId="contest-open-readiness-error"
        />
      ) : checks ? (
        <CheckList
          items={checks.map((check) => ({
            id: check.id,
            isMet: check.isMet,
            label: check.label,
            testId: `contest-open-readiness-${check.id}`,
          }))}
          testId="contest-open-readiness-checks"
        />
      ) : null}
    </OpenContestDialog>
  );
}
