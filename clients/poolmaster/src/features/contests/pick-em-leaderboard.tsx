import { useState } from 'react';
import { displayString } from '@poolmaster/contract/display-strings';
import { LeaderboardKind, formatPickEmRulesName } from '@poolmaster/contract';
import type { ContestDetailDto, ContestEntryStandingSummaryDto } from '@/lib/api';
import { usePickEmLeaderboardQuery } from './use-contest-leaderboard';
import { useMyEntriesFilter } from './use-my-entries-filter';
import { WeeklyLeaderboard } from './weekly-leaderboard';

/** The prefix of the board's test ids. */
const TEST_ID = 'pick-em-leaderboard';

/** What a pick'em row says under the entry's name: its picks right so far, and how many are winning while games are played. */
function picksNote({ standing }: ContestEntryStandingSummaryDto): string | null {
  if (standing.kind !== LeaderboardKind.PICK_EM) return null;
  const right = displayString('page.contests.lbPicksRight', { n: standing.correctPickCount });
  return standing.winningInPlayPickCount === null ? right : `${right} · ${displayString('page.contests.lbPicksWinningNow', { n: standing.winningInPlayPickCount })}`;
}

/**
 * A pick'em contest's season leaderboard (#718, #4097): each entry's place and season points, its
 * picks right so far, and how many are winning in the games being played. Opening an entry reads
 * its picks in the week shown. Read again when the API says to while the contest is live, so
 * places move with the results.
 */
export function PickEmLeaderboard({ contest }: { contest: ContestDetailDto }) {
  const [search, setSearch] = useState('');
  const { isOn: mine } = useMyEntriesFilter();
  const wholeQuery = usePickEmLeaderboardQuery(contest.id);
  const shownQuery = usePickEmLeaderboardQuery(contest.id, { mine, search });
  return (
    <WeeklyLeaderboard
      action="pickEmLeaderboard.load.failed"
      contest={contest}
      onSearch={setSearch}
      search={search}
      shownQuery={shownQuery}
      testId={TEST_ID}
      wholeQuery={wholeQuery}
      wordsOf={(board) => ({
        summary: <span data-testid={`${TEST_ID}-mode`}>{formatPickEmRulesName(board)}</span>,
        notes: (isUnderWay) => (isUnderWay ? null : <p data-testid={`${TEST_ID}-not-started`}>{displayString('page.contests.lbPickEmNotStarted')}</p>),
        noteOf: picksNote,
        finalScoreOf: (totalText) => totalText,
      })}
    />
  );
}
