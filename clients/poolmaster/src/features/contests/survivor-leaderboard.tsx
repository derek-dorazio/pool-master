import { useState } from 'react';
import { displayString } from '@poolmaster/contract/display-strings';
import { LeaderboardKind, describeSurvivorRules } from '@poolmaster/contract';
import type { ContestDetailDto, ContestEntryStandingSummaryDto, SurvivorLeaderboardResponse } from '@/lib/api';
import { formatNumber, OnOffBadge, useDisplayPreferences } from '@/features/shared/ui';
import { survivorPickLabel, survivorStandingDetail, type SurvivorStanding } from './survivor-board';
import { useSurvivorLeaderboardQuery } from './use-contest-leaderboard';
import { useMyEntriesFilter } from './use-my-entries-filter';
import { WeeklyLeaderboard } from './weekly-leaderboard';

/** The prefix of the board's test ids. */
const TEST_ID = 'survivor-leaderboard';

function survivorStandingOf({ standing }: ContestEntryStandingSummaryDto): SurvivorStanding | null {
  return standing.kind === LeaderboardKind.SURVIVOR ? standing : null;
}

/** What a survivor row says under the entry's name: whether it is in, and its pick in the week being played once that shows. */
function SurvivorNote({ board, entry }: { board: SurvivorLeaderboardResponse; entry: ContestEntryStandingSummaryDto }) {
  const standing = survivorStandingOf(entry);
  if (standing === null) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <OnOffBadge
        detail={survivorStandingDetail(standing, board)}
        on={standing.alive}
        testId={`${TEST_ID}-standing-${entry.id}`}
        words={{ on: displayString('page.contests.survIn'), off: displayString('page.contests.survOut') }}
      />
      {standing.currentWeekPick === null ? null : (
        <span data-testid={`${TEST_ID}-pick-${entry.id}`}>{displayString('page.contests.lbSurvivorPicked', { team: survivorPickLabel(standing.currentWeekPick) })}</span>
      )}
    </span>
  );
}

/**
 * A survivor contest's leaderboard (#719, #1757, #4097): under each entry's name its status ("In",
 * "In · 1 life left", "Out · Week 9") and its pick in the week being played, from that game's
 * kickoff, with the weeks it survived as its total. Opening an entry reads its pick in the week
 * shown and how it went. On a playoff bracket (#785) each round is a week, named as the bracket
 * names it. Read again when the API says to while the contest is live, so entries drop out as
 * results come in.
 */
export function SurvivorLeaderboard({ contest }: { contest: ContestDetailDto }) {
  const { locale } = useDisplayPreferences();
  const [search, setSearch] = useState('');
  const { isOn: mine } = useMyEntriesFilter();
  const wholeQuery = useSurvivorLeaderboardQuery(contest.id);
  const shownQuery = useSurvivorLeaderboardQuery(contest.id, { mine, search });
  return (
    <WeeklyLeaderboard
      action="survivorLeaderboard.load.failed"
      contest={contest}
      onSearch={setSearch}
      search={search}
      shownQuery={shownQuery}
      testId={TEST_ID}
      wholeQuery={wholeQuery}
      wordsOf={(board) => {
        const stillIn = board.entries.filter((entry) => survivorStandingOf(entry)?.alive).length;
        return {
          summary: <span data-testid={`${TEST_ID}-rules`}>{describeSurvivorRules(board.rules)}</span>,
          notes: (isUnderWay) => (
            <>
              {board.entries.length ? (
                <p data-testid={`${TEST_ID}-still-in`}>{displayString('page.contests.lbStillIn', { count: stillIn, n: formatNumber(stillIn, locale) })}</p>
              ) : null}
              {isUnderWay ? null : <p data-testid={`${TEST_ID}-not-started`}>{displayString('page.contests.lbSurvivorNotStarted')}</p>}
            </>
          ),
          noteOf: (entry) => <SurvivorNote board={board} entry={entry} />,
          finalScoreOf: (totalText) => displayString('page.contests.lbWeeksSurvivedTotal', { total: totalText }),
          totalCaption: displayString('page.contests.lbWeeks'),
        };
      }}
    />
  );
}
