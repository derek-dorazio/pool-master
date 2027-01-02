import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { ContestBoard, ContestEntryRefusal, assertNever, formatContestTypeName } from '@poolmaster/contract';
import type { ContestDetailDto, ContestEntryListResponse } from '@/lib/api';
import type { AsOf } from '@/lib/timed-read';
import { buildLeagueAdminContestPath, buildLeaguePath } from '@/features/leagues/league-routing';
import { buildHowToPlayFormatPath } from '@/features/event-pages/event-page-paths';
import { formatPlanLimit } from '@/features/plans/plan-labels';
import { PlanNote } from '@/features/plans/components';
import { Notice, actionOf, formatNumber, useDisplayPreferences, type ActionData, type PageFacts } from '@/features/shared/ui';
import { ContestPageFrame } from './contest-header';
import { ContestEntryListSquaresPendingSection } from './contest-entry-list-squares-pending-section';
import { EntryList, useStartEntry, withdrawEntryAction } from './components';
import { sendEntryReminderAction } from './send-entry-reminder';
import { SquaresBoardView } from './squares-board-view';
import { useLinkedEntry } from './use-linked-entry';
import { contestSchedule } from './use-contest-schedule';
import { contestEntriesQueryOptions, contestEntryReads } from './use-contest-entries';
import { useContestLeagueCode } from './use-contest-league';
import { useLiveContest } from './use-contest-query';

/** How the contest is played, when it runs and closes, and who is in: the header's line, in that order. */
function headerFacts(contest: ContestDetailDto, { enteredTeamCount, entries, leagueTeamCount }: ContestEntryListResponse, { asOf, locale }: { asOf: AsOf | null; locale: string }): NonNullable<PageFacts['facts']> {
  const format = formatContestTypeName(contest.contestType);
  const schedule = contestSchedule(contest);
  const listed = formatNumber(entries.length, locale);
  const entered = contest.entriesPerContest === null ? listed : displayString('page.contests.listCountOfCap', { entered: listed, cap: formatPlanLimit(contest.entriesPerContest, locale) });
  return [
    {
      kind: 'text',
      text: format,
      help: {
        label: displayString('page.contests.listHowFormatWorks', { format }),
        learnMore: { label: displayString('page.contests.listHowToPlay'), to: buildHowToPlayFormatPath(contest.sportUrlSegment, contest.contestType) },
        testId: 'contest-how-to-play',
        text: displayString('page.contests.listHowFormatPlayed', { format }),
      },
    },
    ...(schedule ? [{ kind: 'labelledDate' as const, label: displayString('page.contests.listStarts'), value: schedule.startsAt }] : []),
    ...(schedule?.endsAt ? [{ kind: 'labelledDate' as const, label: displayString('page.contests.listEnds'), value: schedule.endsAt }] : []),
    // The lock (#3079), while the API says entries are open; once it passes the fact goes, and the API's next answer says what is next.
    ...(contest.entriesOpen && contest.locksAt ? [{ kind: 'timeUntil' as const, label: displayString('page.contests.listEntriesCloseIn'), until: contest.locksAt, asOf }] : []),
    ...(contest.isBeingSetUp ? [] : [{ kind: 'text' as const, text: displayString('page.contests.listEnteredCount', { entered }) }]),
    // Both numbers are the entry list's (#4108): how many teams have entered, and how many the league has.
    ...(contest.entriesOpen ? [{ kind: 'text' as const, text: displayString('page.contests.listMembersEntered', { entered: formatNumber(enteredTeamCount, locale), total: formatNumber(leagueTeamCount, locale) }) }] : []),
  ];
}

/** Why this viewer cannot start another entry, where the page says it (#3980). A full contest has its own notice, for everyone. */
function EntriesUsedNotice({ refusal }: { refusal: ContestEntryRefusal | null }) {
  switch (refusal) {
    case ContestEntryRefusal.TEAM_ENTRIES_USED:
      return <Notice data-testid="contest-board-entries-used">{enumLabel('ContestEntryRefusal', refusal)}</Notice>;
    case ContestEntryRefusal.CONTEST_FULL:
    case ContestEntryRefusal.ENTRIES_CLOSED:
    case ContestEntryRefusal.NO_TEAM:
    case null:
      return null;
    default:
      return assertNever(refusal);
  }
}

/** What the page is a list of: the entries, or a squares contest's board, where an entry is its boxes. A contest being set up has nobody to list (#1768). */
function Entrants({ contest, leagueCode }: { contest: ContestDetailDto; leagueCode: string }) {
  const { entryId: linkedEntryId } = useLinkedEntry();
  switch (contest.board) {
    case ContestBoard.SQUARES:
      return contest.isBeingSetUp ? <ContestEntryListSquaresPendingSection /> : (
        <SquaresBoardView
          canManage={contest.canManage}
          contest={contest}
          // Before lock a member's link opens only their own entry; a commissioner's opens any
          // entry, which they then claim boxes for.
          linkedEntryId={contest.canManage ? linkedEntryId : contest.myEntryIds.find((entryId) => entryId === linkedEntryId) ?? null}
          myEntryIds={contest.myEntryIds}
        />
      );
    case ContestBoard.BRACKET:
    case ContestBoard.PICK_EM:
    case ContestBoard.ROSTER:
    case ContestBoard.SURVIVOR:
      return contest.isBeingSetUp ? null : <EntryList contest={contest} leagueCode={leagueCode} />;
    default:
      return assertNever(contest.board);
  }
}

/** Withdraw for a squares contest's own entries, which have no row of their own (#2673): the entry list's rows hold it in every other. */
function squaresWithdrawals(contest: ContestDetailDto, { entries }: ContestEntryListResponse): ActionData[] {
  switch (contest.board) {
    case ContestBoard.SQUARES:
      return entries.filter(({ id }) => contest.myEntryIds.includes(id)).flatMap((entry) => withdrawEntryAction(contest, entry, { naming: true }) ?? []);
    case ContestBoard.BRACKET:
    case ContestBoard.PICK_EM:
    case ContestBoard.ROSTER:
    case ContestBoard.SURVIVOR:
      return [];
    default:
      return assertNever(contest.board);
  }
}

/**
 * A contest's page while entries are open (#1739): the header says how it is played, when it
 * closes and who is in, and starts an entry; under it, who has entered (`EntryList`) or a squares
 * contest's board. Other teams' entries are listed once submitted: the API leaves their drafts out.
 */
export function ContestEntryListPage({ contest }: { contest: ContestDetailDto }) {
  const displayPreferences = useDisplayPreferences();
  const leagueCode = useContestLeagueCode();
  const asOf = useLiveContest(contest.id, contest, () => contestEntryReads(contest.id));
  const startEntry = useStartEntry(contest, { leagueCode, testId: 'contest-board-create-entry' });
  const { entriesPerContest, entryReminder } = contest;
  const managePath = buildLeagueAdminContestPath(leagueCode, contest.id);
  // In Set up the header leads to where the contest is set up, for a viewer who manages it; nobody can enter it yet.
  const setUpActions = contest.canManage ? [actionOf.goes({ apiAction: 'manage', label: displayString('page.contests.listManageContest'), testId: 'contest-board-manage', to: managePath })] : [];

  return (
    <ContestPageFrame
      contest={contest}
      failed={displayString('page.contests.listLoadEntriesFailed')}
      header={(list) => ({
        actions: [
          ...(contest.isBeingSetUp ? setUpActions : []),
          ...(startEntry === null ? [] : [startEntry]),
          ...(entryReminder === null ? [] : [sendEntryReminderAction(contest, entryReminder, displayPreferences)]),
          ...squaresWithdrawals(contest, list),
        ],
        facts: headerFacts(contest, list, { asOf, locale: displayPreferences.locale }),
      })}
      loading={displayString('page.contests.listLoadingEntries')}
      reads={contestEntriesQueryOptions(contest.id)}
      testId="contest-board"
      wayBack={{ back: { label: displayString('page.contests.pendingBackToLeague'), to: buildLeaguePath(leagueCode) } }}
    >
      {() => (
        <>
          {entryReminder?.unlockedBy ? <PlanNote leagueCode={leagueCode} plan={entryReminder.unlockedBy} testId="contest-board-send-reminder-plan" /> : null}
          {contest.isBeingSetUp ? <Notice data-testid="contest-draft-note">{displayString('page.contests.listCommissionersOnly')}</Notice> : null}
          <EntriesUsedNotice refusal={contest.entryRefusal} />
          {contest.isFull ? (
            // Members never see expansions or prices; those who manage the contest can expand it.
            <Notice action={contest.canManage ? actionOf.goes({ label: displayString('page.contests.listExpandContest'), testId: 'contest-board-full-expand-link', to: managePath }) : undefined} data-testid="contest-board-full">
              {displayString('page.contests.listFull', { cap: formatPlanLimit(entriesPerContest, displayPreferences.locale) })}
            </Notice>
          ) : null}
          <Entrants contest={contest} leagueCode={leagueCode} />
        </>
      )}
    </ContestPageFrame>
  );
}
