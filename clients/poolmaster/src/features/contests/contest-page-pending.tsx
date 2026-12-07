import { displayString } from '@poolmaster/shared/display-strings';
import { useParams } from 'react-router';
import { buildLeaguePath } from '@/features/leagues/league-routing';
import { ErrorState, LinkButton, LoadingState, PendingPage } from '@/features/shared/ui';
import { ApiError } from '@/lib/errors';

/**
 * A contest page's frame while its contest loads (#1739): one copy for the page and the entry list
 * it shows, so a slow load reads the same in both. A failed read drops the frame (#2697): a contest
 * the API cannot find for the viewer (none, or one still in Set up that only its commissioners
 * see) says so and links back to the league, since reading again cannot help; any other failure
 * offers Retry.
 */
export function ContestPagePending({ error, onRetry }: { error: Error | null; onRetry: () => void }) {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  if (error instanceof ApiError && error.code === 'CONTEST_NOT_FOUND') {
    return (
      <ErrorState
        action={<LinkButton to={buildLeaguePath(leagueCode)} variant="subtle">{displayString('page.contests.pendingBackToLeague')}</LinkButton>}
        body={displayString('page.contests.pendingNotFound')}
        onRetry={null}
        testId="contest-page-not-found"
      />
    );
  }
  if (error !== null) return <ErrorState body={displayString('page.contests.pendingLoadFailed')} onRetry={onRetry} testId="contest-page-error" />;
  return (
    <PendingPage testId="contest-page-pending">
      <LoadingState body={displayString('page.contests.pendingLoading')} />
    </PendingPage>
  );
}
