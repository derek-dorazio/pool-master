import { displayString } from '@poolmaster/contract/display-strings';
import { useState, type ComponentType } from 'react';
import { useParams } from 'react-router';
import { ContestBoard, LeaderboardKind } from '@poolmaster/contract';
import type { ContestDetailDto } from '@/lib/api';
import { ErrorState, LoadingState, PendingPage } from '@/features/shared/ui';
import { Leaderboard } from './components';
import { SquaresLeaderboard } from './squares-pages';
import {
  leaderboardReads,
  useBracketLeaderboardQuery,
  useContestLeaderboardQuery,
  usePickEmLeaderboardQuery,
  useSurvivorLeaderboardQuery,
} from './use-contest-leaderboard';
import { useLiveContestQuery } from './use-contest-query';
import { useMyEntriesFilter } from './use-my-entries-filter';

/** What a board says whose rows the API searches (#3173): the viewer's entries alone, those a search finds, or both. */
function useBoardNarrowing() {
  const [search, setSearch] = useState('');
  const { isOn: mine } = useMyEntriesFilter();
  return { narrowing: { mine, search }, searching: { search, onSearch: setSearch } };
}

/** A lineup's board, on the event the viewer turns to (#713); null is the server's choice, its latest revealed. */
function RosterLeaderboard({ contest }: { contest: ContestDetailDto }) {
  const { narrowing, searching } = useBoardNarrowing();
  const [sportEventId, setSportEventId] = useState<string | null>(null);
  const whole = useContestLeaderboardQuery(contest.id, { sportEventId });
  const shown = useContestLeaderboardQuery(contest.id, { sportEventId, ...narrowing });
  return <Leaderboard contest={contest} read={{ kind: LeaderboardKind.ROSTER, whole, shown, onShowEvent: setSportEventId, ...searching }} />;
}

function PickEmLeaderboard({ contest }: { contest: ContestDetailDto }) {
  const { narrowing, searching } = useBoardNarrowing();
  const whole = usePickEmLeaderboardQuery(contest.id);
  const shown = usePickEmLeaderboardQuery(contest.id, narrowing);
  return <Leaderboard contest={contest} read={{ kind: LeaderboardKind.PICK_EM, whole, shown, ...searching }} />;
}

function SurvivorLeaderboard({ contest }: { contest: ContestDetailDto }) {
  const { narrowing, searching } = useBoardNarrowing();
  const whole = useSurvivorLeaderboardQuery(contest.id);
  const shown = useSurvivorLeaderboardQuery(contest.id, narrowing);
  return <Leaderboard contest={contest} read={{ kind: LeaderboardKind.SURVIVOR, whole, shown, ...searching }} />;
}

/** A bracket's board, whose grid searches its own rows. */
function BracketLeaderboard({ contest }: { contest: ContestDetailDto }) {
  const { isOn: mine } = useMyEntriesFilter();
  const whole = useBracketLeaderboardQuery(contest.id);
  const shown = useBracketLeaderboardQuery(contest.id, { mine });
  return <Leaderboard contest={contest} read={{ kind: LeaderboardKind.BRACKET, whole, shown }} />;
}

/** The read each board the API names is drawn from (#4377). */
const BOARDS: Record<ContestBoard, ComponentType<{ contest: ContestDetailDto }>> = {
  [ContestBoard.ROSTER]: RosterLeaderboard,
  [ContestBoard.PICK_EM]: PickEmLeaderboard,
  [ContestBoard.SURVIVOR]: SurvivorLeaderboard,
  [ContestBoard.BRACKET]: BracketLeaderboard,
  [ContestBoard.SQUARES]: SquaresLeaderboard,
};

/**
 * The member-facing contest leaderboard (#110, #111, #112).
 *
 * A contest's page once it is live or final (#1739); before then the same address lists its
 * entries (`ContestEntryListPage`). The contest's answer names its board; this page makes that
 * board's read and `Leaderboard` draws it, or the squares page its grid (#711).
 *
 * Each board says when it is read again (#4097), and the contest is read again when its status
 * check or its board says its status changed (#4095), so a live page follows the contest to its
 * end, and each status change reads the leaderboard once more, which is how the final standings
 * land. Once the contest is COMPLETED the same read serves the standings frozen at settlement, so
 * there is no separate final mode to render.
 */
export function ContestLeaderboardPage() {
  const { contestId = '' } = useParams<{ contestId: string }>();
  const { contestQuery } = useLiveContestQuery(contestId, () => leaderboardReads(contestId));

  if (contestQuery.isLoading) {
    return <PendingPage testId="contest-leaderboard-pending"><LoadingState body={displayString('page.contests.boardLoading')} /></PendingPage>;
  }
  if (!contestQuery.data) {
    return (
      <PendingPage testId="contest-leaderboard-pending">
        <ErrorState
          body={displayString('page.contests.boardLoadFailed')}
          onRetry={() => void contestQuery.refetch()}
        />
      </PendingPage>
    );
  }
  const Board = BOARDS[contestQuery.data.board];
  return <Board contest={contestQuery.data} />;
}
