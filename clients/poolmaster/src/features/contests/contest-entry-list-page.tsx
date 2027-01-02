import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { ContestBoard, ContestEntryRefusal, ContestStatus, formatContestTypeName } from '@poolmaster/contract';
import { useEffect } from 'react';
import { useParams } from 'react-router';
import { buildLeagueAdminContestPath } from '@/features/leagues/league-routing';
import { buildHowToPlayFormatPath } from '@/features/event-pages/event-page-paths';
import { formatPlanLimit } from '@/features/plans/plan-labels';
import { getLogger } from '@/lib/logger';
import { LinkButton, Notice, Text, formatNumber, useDisplayPreferences } from '@/features/shared/ui';
import { ContestPageFrame } from './contest-header';
import { ContestEntryListSquaresPendingSection } from './contest-entry-list-squares-pending-section';
import { ContestPagePending } from './contest-page-pending';
import { useLinkedEntry } from './use-linked-entry';
import { SquaresBoardView } from './squares-board-view';
import { SendReminderAction } from './send-reminder-action';
import { EntryList, firstEntryAction, StartEntryButton } from './components';
import { WithdrawEntryButton } from './withdraw-entry-button';
import { contestSchedule } from './use-contest-schedule';
import { contestEntryReads, useContestEntriesQuery } from './use-contest-entries';
import { useContestLeague } from './use-contest-league';
import { useLiveContestQuery } from './use-contest-query';

/**
 * A contest's page while entries are open (#1739): who has entered (`EntryList`), or a squares
 * contest's board. Other teams' entries are listed once submitted (the server leaves their drafts
 * out).
 * The header's button starts another entry straight on its pick screen while more are allowed;
 * once the contest is full a notice stands there instead.
 */
export function ContestEntryListPage() {
  const logger = getLogger().child({ feature: 'contest-page' });
  const { contestId = '' } = useParams<{ contestId: string }>();
  const { locale } = useDisplayPreferences();

  const { contestQuery, asOf } = useLiveContestQuery(contestId, () => contestEntryReads(contestId));
  const contestEntriesQuery = useContestEntriesQuery(contestId);
  const { leagueCode, viewer } = useContestLeague(contestQuery.data?.leagueId || undefined);
  // Which entries are the viewer's is the contest answer's to say (`myEntryIds`): the list holds names alone.
  const myEntryIds = contestQuery.data?.myEntryIds ?? [];
  const linkedEntry = useLinkedEntry();

  useEffect(() => {
    if (contestQuery.isError) {
      logger.warn(
        { action: 'contestPage.contest.failed', data: { contestId, leagueCode }, err: contestQuery.error },
        'Contest page failed to load contest data',
      );
    }
  }, [contestId, contestQuery.error, contestQuery.isError, leagueCode, logger]);

  if (!contestQuery.data) {
    return <ContestPagePending error={contestQuery.error} onRetry={() => void contestQuery.refetch()} />;
  }

  const contest = contestQuery.data;
  const schedule = contestSchedule(contest);
  const entries = contestEntriesQuery.data?.entries ?? [];
  // Whether the contest takes entries now is the API's answer (#2881).
  const entriesOpen = contest.entriesOpen;
  const entryList = contestEntriesQuery.data;
  const entryCap = contest.entriesPerContest;
  // Whether the contest is full is the API's answer (#3133), by the cap rule the entry create applies.
  const isFull = contest.isFull;
  // The API decides who can start an entry (#2633): it knows the team's entry limit as well as the cap.
  const canCreateEntry = contest.entryRefusal === null;
  // And who can withdraw one, or change it on its pick screen (#2673, #2873): until the entry cutoff, for every contest type.
  const canWithdraw = contest.canWithdraw;
  const hasMine = myEntryIds.length > 0;
  const linkedMineId = myEntryIds.find((entryId) => entryId === linkedEntry.entryId) ?? null;
  const isSetUp = contest.status === ContestStatus.DRAFT;
  // Whether the viewer manages the contest is the API's answer (#2873): its commissioners and root admins.
  const canManage = contest.canManage;
  const listedCount = formatNumber(entries.length, locale);
  const countFigure = entryCap === null
    ? listedCount
    : displayString('page.contests.listCountOfCap', { entered: listedCount, cap: formatPlanLimit(entryCap, locale) });

  const contestTypeName = formatContestTypeName(contest.contestType);

  return (
    <ContestPageFrame
      contest={contest}
      header={{
        actions: isSetUp && canManage ? (
          <LinkButton data-action="manage" data-testid="contest-board-manage" size="sm" to={buildLeagueAdminContestPath(leagueCode, contest.id)}>
            {displayString('page.contests.listManageContest')}
          </LinkButton>
        ) : canCreateEntry ? (
          <StartEntryButton
            action={hasMine ? 'add-entry' : firstEntryAction(contest.membersPick)}
            contest={contest}
            label={hasMine ? displayString('page.contests.listCreateAnotherEntry') : contest.membersPick ? displayString('page.contests.listMakeYourPicks') : displayString('page.contests.listJoinTheDraw')}
            leagueCode={leagueCode}
            testId="contest-board-create-entry"
          />
        ) : null,
        facts: [
          {
            kind: 'text',
            text: contestTypeName,
            help: {
              label: displayString('page.contests.listHowFormatWorks', { format: contestTypeName }),
              learnMore: { label: displayString('page.contests.listHowToPlay'), to: buildHowToPlayFormatPath(contest.sportUrlSegment, contest.contestType) },
              testId: 'contest-how-to-play',
              text: displayString('page.contests.listHowFormatPlayed', { format: contestTypeName }),
            },
          },
          ...(schedule ? [{ kind: 'labelledDate' as const, label: displayString('page.contests.listStarts'), value: schedule.startsAt }] : []),
          ...(schedule?.endsAt ? [{ kind: 'labelledDate' as const, label: displayString('page.contests.listEnds'), value: schedule.endsAt }] : []),
          // The lock (#3079), while the API says entries are open; once it passes the fact goes and the next answer says what is next.
          ...(entriesOpen && contest.locksAt ? [{ kind: 'timeUntil' as const, label: displayString('page.contests.listEntriesCloseIn'), until: contest.locksAt, asOf }] : []),
          // The list's own rows, counted once it is here. Nobody can enter a contest being set up, so it has no count to give.
          ...(isSetUp || !entryList ? [] : [{ kind: 'text' as const, text: displayString('page.contests.listEnteredCount', { entered: countFigure }) }]),
        ],
      }}
      testId="contest-board"
    >
      {isSetUp ? (
        <Notice data-testid="contest-draft-note">{displayString('page.contests.listCommissionersOnly')}</Notice>
      ) : null}

      {/* Why this viewer cannot start another entry is the API's answer (#3980), shown before any pick screen. */}
      {contest.entryRefusal === ContestEntryRefusal.TEAM_ENTRIES_USED ? (
        <Notice data-testid="contest-board-entries-used">{enumLabel('ContestEntryRefusal', contest.entryRefusal)}</Notice>
      ) : null}

      {entriesOpen && isFull ? (
        <Notice data-testid="contest-board-full">
          {displayString('page.contests.listFull', { cap: formatPlanLimit(entryCap, locale) })}
          {/* Members never see expansions or prices; its commissioners can expand it. */}
          {viewer.managesLeague ? (
            <>
              {' '}
              <LinkButton
                data-testid="contest-board-full-expand-link"
                to={buildLeagueAdminContestPath(leagueCode, contest.id)}
                variant="link"
              >
                {displayString('page.contests.listExpandContest')}
              </LinkButton>
            </>
          ) : null}
        </Notice>
      ) : null}

      {/* Both numbers are the entry list's (#4108): how many teams have entered, and how many the league has. Its commissioner can remind the rest (#4109). */}
      {entriesOpen && entryList ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Text as="p" data-testid="contest-board-members-entered">
            {displayString('page.contests.listMembersEntered', { entered: formatNumber(entryList.enteredTeamCount, locale), total: formatNumber(entryList.leagueTeamCount, locale) })}
          </Text>
          {contest.entryReminder ? <SendReminderAction contest={contest} leagueCode={leagueCode} offer={contest.entryReminder} /> : null}
        </div>
      ) : null}

      {/* A contest being set up has nobody to list (#1768); a squares board waits for it to open. */}
      {isSetUp ? (
        contest.board === ContestBoard.SQUARES ? (
          <ContestEntryListSquaresPendingSection />
        ) : null
      ) : contest.board === ContestBoard.SQUARES ? (
        <>
          {/* A squares entry has no row of its own, so its Withdraw sits above the board (#2673, #2819). */}
          {canWithdraw && hasMine ? (
            <div className="flex flex-wrap justify-end gap-2" data-testid="squares-own-entries">
              {entries.filter((entry) => myEntryIds.includes(entry.id)).map((entry) => (
                <WithdrawEntryButton contest={contest} entryId={entry.id} entryName={entry.name} key={entry.id} />
              ))}
            </div>
          ) : null}
          <SquaresBoardView
            canManage={canManage}
            contest={contest}
            // Before lock a member's link opens only their own entry; a commissioner's opens any
            // entry, which they then claim boxes for.
            linkedEntryId={canManage ? linkedEntry.entryId : linkedMineId}
            myEntryIds={contest.myEntryIds}
          />
        </>
      ) : (
        <EntryList contest={contest} leagueCode={leagueCode} />
      )}
    </ContestPageFrame>
  );
}
