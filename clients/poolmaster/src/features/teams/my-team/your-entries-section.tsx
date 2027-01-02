import type { ReactNode } from 'react';
import { ContestEntryStatus, ContestStatus } from '@poolmaster/contract';
import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import type { ContestSummaryDto, MyContestEntrySummaryDto } from '@/lib/api';
import { describeOpenSlotPicks } from '@/features/contests/my-contest-entry';
import { shownCurrentContests } from '@/features/contests/current-contests';
import { myContestEntriesOf, myContestEntriesQueryOptions } from '@/features/contests/use-contest-entries';
import { leagueContestsQueryOptions } from '@/features/contests/use-league-contests-query';
import { buildLeagueContestEntryPath, buildLeagueContestPath } from '@/features/leagues/league-routing';
import {
  DateDisplay,
  SectionCard,
  SectionRow,
  SectionRows,
  actionOf,
  type ActionData,
} from '@/features/shared/ui';

/**
 * My team's Your entries (#1763): one row per entry the team has in a current contest, "Sharks 1 ·
 * CFP Championship Stars", in Home's order (open soonest closing, then live). A row says where the
 * entry stands, Submitted or Draft and when entries close, or Live, and offers Edit picks while
 * entries are open; a live entry's place is on its contest's page (#4166). The row opens the contest page. It reads the same two queries as
 * League Home, so moving between them reads nothing again.
 */
export function YourEntriesSection({ leagueCode, leagueId }: { leagueCode: string; leagueId: string }) {
  return (
    <SectionCard
      empty={{ when: (data) => entryRowsOf(data).length === 0, words: displayString('page.teams.yourEntriesYouHaveNo') }}
      failed={displayString('page.teams.yourEntriesWeCouldnT')}
      loading={displayString('page.teams.yourEntriesLoadingYourEntries')}
      reads={{ contests: leagueContestsQueryOptions(leagueId), entries: myContestEntriesQueryOptions(leagueId) }}
      rows={2}
      testId="my-team-your-entries"
      title={displayString('page.teams.yourEntriesYourEntries')}
    >
      {(data) => <EntryRows leagueCode={leagueCode} rows={entryRowsOf(data)} />}
    </SectionCard>
  );
}

type EntryRow = { contest: ContestSummaryDto; entry: MyContestEntrySummaryDto };

/**
 * One row per entry, under its contest and in the contests' order. Each entry carries its status
 * and the slot waiting for its picks, as the API answers them (#3317).
 */
function entryRowsOf({ contests, entries }: { contests: ContestSummaryDto[]; entries: MyContestEntrySummaryDto[] }): EntryRow[] {
  return shownCurrentContests(contests, { showDrafts: false })
    .flatMap((contest) => myContestEntriesOf(entries, contest.id).map((entry) => ({ contest, entry })));
}

function EntryRows({ leagueCode, rows }: { leagueCode: string; rows: readonly EntryRow[] }) {
  return (
    <SectionRows>
      {rows.map(({ contest, entry }) => {
        const testId = `my-team-entry-${entry.id}`;
        // The slot asking for picks is the API's answer, and it names one only on a live contest (#2641).
        const weekPicks = describeOpenSlotPicks(leagueCode, contest.id, [entry]);
        // Whether the entry can still change is the API's answer (#2881).
        const picks = contest.entriesOpen ? PICKS_ACTION[entry.status](buildLeagueContestEntryPath(leagueCode, contest.id, entry.id), `${testId}-edit-picks`) : null;
        return (
          <SectionRow
            actions={picks
              ? [picks]
              : weekPicks ? [actionOf.goes({ label: weekPicks.label, testId: `${testId}-week-picks`, to: weekPicks.to })] : undefined}
            facts={<span data-testid={`${testId}-status`}>{ENTRY_FACTS[contest.status](contest, entry)}</span>}
            key={entry.id}
            name={`${entry.name} · ${contest.name}`}
            testId={testId}
            to={buildLeagueContestPath(leagueCode, contest.id)}
          />
        );
      })}
    </SectionRows>
  );
}

/** Edit picks once the entry is submitted, else the way to finish them: both open the entry. */
const PICKS_ACTION: Record<MyContestEntrySummaryDto['status'], (to: string, testId: string) => ActionData> = {
  [ContestEntryStatus.SUBMITTED]: (to, testId) => actionOf.edit({ label: displayString('page.teams.yourEntriesEditPicks'), testId, to }),
  [ContestEntryStatus.DRAFT]: (to, testId) => actionOf.goes({ label: displayString('page.teams.yourEntriesFinishYourPicks'), testId, to }),
};

/** Where the entry stands and, while entries are open, when they close. */
function standingFacts(contest: ContestSummaryDto, entry: MyContestEntrySummaryDto) {
  const status = enumLabel('ContestEntryStatus', entry.status);
  return contest.entriesOpen && contest.locksAt
    ? <>{status} · {displayString('page.teams.entriesCloses')} <DateDisplay timeStyle={null} tone="inherit" value={contest.locksAt} /></>
    : status;
}

/** The row's line under each status of its contest: a live one says only that it is live. */
const ENTRY_FACTS: Record<ContestSummaryDto['status'], (contest: ContestSummaryDto, entry: MyContestEntrySummaryDto) => ReactNode> = {
  [ContestStatus.ACTIVE]: () => displayString('page.teams.yourEntriesLive'),
  [ContestStatus.DRAFT]: standingFacts,
  [ContestStatus.OPEN]: standingFacts,
  [ContestStatus.COMPLETED]: standingFacts,
};
