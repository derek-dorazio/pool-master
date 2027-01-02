import { useState } from 'react';
import { ContestBoard, LeaderboardKind, assertNever } from '@poolmaster/contract';
import type { ContestDetailDto } from '@/lib/api';
import { Leaderboard } from './components';
import { SquaresLeaderboard } from './squares-pages';
import {
  leaderboardReads,
  useBracketLeaderboardQuery,
  useContestLeaderboardQuery,
  usePickEmLeaderboardQuery,
  useSurvivorLeaderboardQuery,
} from './use-contest-leaderboard';
import { useLiveContest } from './use-contest-query';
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

/**
 * A contest's page once the API says its results are shown, live or final (#1739); before then the
 * same address lists its entries (`ContestEntryListPage`). The contest's answer names its board:
 * this page makes that board's read and `Leaderboard` draws it, or the squares page its grid (#711).
 *
 * Each board says when it is read again (#4097), and the contest is read again when its status
 * check or its board says its status changed (#4095), so a live page follows the contest to its
 * end, and each status change reads the leaderboard once more, which is how the final standings
 * land. Once the contest is final the same read serves the standings settlement saved, so there is
 * no separate final mode to draw.
 */
export function ContestLeaderboardPage({ contest }: { contest: ContestDetailDto }) {
  useLiveContest(contest.id, contest, () => leaderboardReads(contest.id));
  switch (contest.board) {
    case ContestBoard.ROSTER:
      return <RosterLeaderboard contest={contest} />;
    case ContestBoard.PICK_EM:
      return <PickEmLeaderboard contest={contest} />;
    case ContestBoard.SURVIVOR:
      return <SurvivorLeaderboard contest={contest} />;
    case ContestBoard.BRACKET:
      return <BracketLeaderboard contest={contest} />;
    case ContestBoard.SQUARES:
      return <SquaresLeaderboard contest={contest} />;
    default:
      return assertNever(contest.board);
  }
}
