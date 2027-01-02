import { displayString } from '@poolmaster/contract/display-strings';
import { Navigate, useParams } from 'react-router';
import { buildLeagueContestPath, buildLeaguePath } from '@/features/leagues/league-routing';
import { PageByRead } from '@/features/shared/ui';
import { ContestEntryListPage } from './contest-entry-list-page';
import { ContestLeaderboardPage } from './contest-leaderboard-page';
import { contestQueryOptions } from './use-contest-query';

/**
 * A contest's one page (#1739), at one address for every stage: while entries are open it lists
 * who has entered, and once the API says its results are shown it is the leaderboard. There are no
 * tabs, and a contest that goes live while the page is open turns into its leaderboard, since each
 * view reads the contest live.
 */
export function ContestPage() {
  const { contestId = '', leagueCode = '' } = useParams<{ contestId: string; leagueCode: string }>();
  return (
    <PageByRead
      failed={displayString('page.contests.pendingLoadFailed')}
      loading={displayString('page.contests.pendingLoading')}
      reads={contestQueryOptions(contestId)}
      testId="contest-page"
      wayBack={{
        back: { label: displayString('page.contests.pendingBackToLeague'), to: buildLeaguePath(leagueCode) },
        // None, or one still in Set up, which only its commissioners see (#2697).
        notFound: { title: displayString('page.contests.pendingNotFoundTitle'), body: displayString('page.contests.pendingNotFound') },
      }}
    >
      {(contest) => (contest.resultsShown ? <ContestLeaderboardPage contest={contest} /> : <ContestEntryListPage contest={contest} />)}
    </PageByRead>
  );
}

/** The old leaderboard address (`/contests/<contest>/leaderboard`), from links and emails sent before #1739: the contest's page. */
export function ContestLeaderboardRedirect() {
  const { contestId = '', leagueCode = '' } = useParams<{ contestId: string; leagueCode: string }>();
  return <Navigate replace to={buildLeagueContestPath(leagueCode, contestId)} />;
}
