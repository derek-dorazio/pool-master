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
  EditButton,
  LinkButton,
  SectionCard,
  SectionRow,
  SectionRows,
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
        const { status } = entry;
        const testId = `my-team-entry-${entry.id}`;
        // Whether the entry can still change is the API's answer (#2881).
        const isOpen = contest.entriesOpen;
        let facts: ReactNode;
        if (contest.status === ContestStatus.ACTIVE) {
          facts = displayString('page.teams.yourEntriesLive');
        } else if (isOpen && contest.locksAt) {
          facts = <>{enumLabel('ContestEntryStatus', status)} · {displayString('page.teams.entriesCloses')} <DateDisplay timeStyle={null} tone="inherit" value={contest.locksAt} /></>;
        } else {
          facts = enumLabel('ContestEntryStatus', status);
        }
        // A live contest picked week by week still asks this entry for the week taking picks now (#2641).
        const weekPicks = contest.status === ContestStatus.ACTIVE ? describeOpenSlotPicks(leagueCode, contest.id, [entry]) : null;
        return (
          <SectionRow
            actions={isOpen && status === ContestEntryStatus.SUBMITTED ? (
              <EditButton data-testid={`${testId}-edit-picks`} label={displayString('page.teams.yourEntriesEditPicks')} size="sm" to={buildLeagueContestEntryPath(leagueCode, contest.id, entry.id)} />
            ) : isOpen ? (
              <LinkButton data-testid={`${testId}-edit-picks`} size="sm" to={buildLeagueContestEntryPath(leagueCode, contest.id, entry.id)}>
                {displayString('page.teams.yourEntriesFinishYourPicks')}
              </LinkButton>
            ) : weekPicks ? (
              <LinkButton data-testid={`${testId}-week-picks`} size="sm" to={weekPicks.to}>{weekPicks.label}</LinkButton>
            ) : undefined}
            facts={<span data-testid={`${testId}-status`}>{facts}</span>}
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
