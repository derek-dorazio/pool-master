import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { ContestEntryRefusal, ContestEntryStatus, ContestFormat, ContestStatus, ContestType, formatDollars, formatContestTypeName } from '@poolmaster/contract';
import { Pencil } from 'lucide-react';
import { useEffect } from 'react';
import { Link, useParams } from 'react-router';
import type { ContestDetailDto, ContestEntryDetailDto, ContestEntrySpendDto, ContestEntrySummaryDto } from '@/lib/api';
import {
  buildLeagueAdminContestPath,
  buildLeagueContestEntryPath,
} from '@/features/leagues/league-routing';
import { buildHowToPlayFormatPath } from '@/features/event-pages/event-page-paths';
import { formatPlanLimit } from '@/features/plans/plan-labels';
import { getLogger } from '@/lib/logger';
import {
  Button,
  Countdown,
  DateDisplay,
  EmptyState,
  ErrorState,
  ExpandableRow,
  HelpTip,
  LinkButton,
  LoadingState,
  Notice,
  SectionCard,
  Text,
  Tile,
  cn,
  formatNumber,
  useDisplayPreferences,
  useMinuteClock,
} from '@/features/shared/ui';
import { currentSlot, entrySlotStatus, eventOfCurrentSlot, type ContestCoveredSlot } from './contest-events';
import { ContestPageFrame } from './contest-header';
import { ContestEntryListSquaresPendingSection } from './contest-entry-list-squares-pending-section';
import { ContestPagePending } from './contest-page-pending';
import { EntryDetailsPeek } from './entry-details-peek';
import { EntryLineupPicks } from './entry-lineup-picks';
import { contestRosterParticipantNoun } from './contest-sport';
import { EntryDetailsToggle } from './entry-details-toggle';
import { useOpenEntryRows } from './use-open-entry-rows';
import { useLandOnEntry, useLinkedEntry } from './use-linked-entry';
import { MineMarker } from './mine-marker';
import { CONTEST_TYPE_ICONS } from './contest-type-icons';
import { SquaresBoardView } from './squares-board-view';
import { SendReminderAction } from './send-reminder-action';
import { firstEntryAction } from './start-entry-action';
import { StartEntryButton } from './start-entry-button';
import { WithdrawEntryButton } from './withdraw-entry-button';
import { contestSchedule } from './use-contest-schedule';
import { contestEntryReads, useContestEntriesQuery, useContestEntryQuery } from './use-contest-entries';
import { useContestLeague } from './use-contest-league';
import { useLiveContestQuery } from './use-contest-query';
import { PickEmEntryPicks } from './pick-em-entry-picks';
import { useSurvivorEntryPick } from './survivor-entry-pick';

const BracketIcon = CONTEST_TYPE_ICONS[ContestType.BRACKET];

/**
 * Whether an entry row of this contest opens to its picks on the entry list. A lineup's does, and
 * a pick'em entry's opens to the week's games (#1751). A survivor entry's one pick fits on its
 * status line (#1757), and bracket and squares rows are still in design (#1739), so the viewer's
 * own open their pick screen through ✎ instead.
 */
function opensToPicks(contest: Pick<ContestDetailDto, 'contestFormat' | 'contestType'>) {
  return contest.contestFormat === ContestFormat.ROSTER || contest.contestType === ContestType.PICK_EM;
}

/**
 * An entry's own line under its name: submitted, or a draft and how many picks it holds, and in a
 * budget contest what its picks cost of the cap.
 */
function describeOwnEntry(entry: ContestEntryDetailDto, currentSlot: ContestCoveredSlot | null, spend: ContestEntrySpendDto | undefined) {
  const status = entrySlotStatus(entry, currentSlot) === ContestEntryStatus.SUBMITTED
    ? displayString('page.contests.listSubmitted')
    : displayString('page.contests.listDraftPicks', { picks: formatPickCount(entry.picksCount) });
  if (!spend) {
    return status;
  }
  return spend.salaryCap === null
    ? displayString('page.contests.listStatusSpent', { status, spent: formatDollars(spend.spent) })
    : displayString('page.contests.listStatusSpentOfCap', { status, spent: formatDollars(spend.spent), cap: formatDollars(spend.salaryCap) });
}

function formatPickCount(count: number) {
  return displayString('page.contests.listPicks', { count });
}

/** The entry's spend in the event the page shows, as the API gives it (#3140); none outside a budget contest. */
function spendInEvent(entry: ContestEntryDetailDto, sportEventId: string | undefined) {
  return entry.spends.find((spend) => spend.sportEventId === sportEventId);
}

/** The entry's picks in the event the page shows: a multi-event contest's entry holds each event's. */
function picksInEvent(entry: ContestEntryDetailDto, sportEventId: string | undefined) {
  return entry.participants.filter((pick) => pick.sportEventId === sportEventId);
}

/**
 * One entry on the list: its name, the team that made it and the (i) peek to that team, and for
 * the viewer's own, the Yours mark, its status and ✎ to its pick screen, where both its picks and
 * its name change. The list answers names alone; the viewer's own entry is read whole by its id
 * for its status line and its picks, and nobody else's is.
 */
function EntryRow({
  canWithdraw,
  contest,
  currentEventId,
  currentSlot,
  entry,
  isMine,
  isOpen,
  leagueCode,
  onToggle,
}: {
  /** Whether the API says the viewer can withdraw or rename their entries now (#2673, #2873): Withdraw and ✎ on their own rows. */
  canWithdraw: boolean;
  contest: ContestDetailDto;
  currentEventId: string | undefined;
  /** The covered slot the page shows: a pick'em or survivor week is its own (18.A0). */
  currentSlot: ContestCoveredSlot | null;
  entry: ContestEntrySummaryDto;
  isMine: boolean;
  isOpen: boolean;
  leagueCode: string;
  onToggle: () => void;
}) {
  // The viewer's own entry, read whole: its row says so while it loads, and offers Try again if the read fails.
  const ownQuery = useContestEntryQuery(contest.id, entry.id, isMine);
  const own = ownQuery.data?.entry;
  // A survivor entry of the viewer's names its team on its status line (#1757).
  const survivorPick = useSurvivorEntryPick(contest, entry.id, currentSlot, isMine && contest.contestType === ContestType.SURVIVOR);
  const entryPath = buildLeagueContestEntryPath(leagueCode, contest.id, entry.id);
  // A bracket's own entries open their bracket from the icon before the name (#1753); the other
  // formats keep ✎ at the row's end.
  const editsFromIcon = isMine && canWithdraw && contest.contestType === ContestType.BRACKET;
  const summary = (
    <div className="flex items-center justify-between gap-3">
      <span className="block min-w-0">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="flex items-center">
            {editsFromIcon ? (
              <Button
                aria-label={displayString('page.contests.listEditBracketOf', { name: entry.name })}
                asChild
                placement={{ inLine: "md", spaceAfter: true }}
                data-action="edit-picks"
                data-testid={`contest-board-edit-entry-${entry.id}`}
                size="xs"
                variant="icon"
              >
                <Link title={displayString('page.contests.listEditBracket')} to={entryPath}>
                  <BracketIcon aria-hidden size={16} />
                </Link>
              </Button>
            ) : null}
            <Text variant="strong">{entry.name}</Text>
            <span className="ml-2"><Text data-testid={`contest-board-entry-team-${entry.id}`} tone="muted" variant="caption">{entry.squad.name}</Text></span>
            <EntryDetailsPeek
              className="-my-2"
              entryName={entry.name}
              leagueCode={leagueCode}
              leagueId={contest.leagueId}
              squadId={entry.squad.id}
              testId={`contest-board-entry-peek-${entry.id}`}
            />
          </span>
          {isMine ? <MineMarker /> : null}
        </span>
        {own ? (
          <div className="mt-1">
            <Text as="p" data-testid={`contest-board-entry-status-${entry.id}`} tone="muted" variant="caption">
              {describeOwnEntry(own, currentSlot, spendInEvent(own, currentEventId))}
              {survivorPick === null ? null : ` · ${survivorPick}`}
            </Text>
          </div>
        ) : isMine && ownQuery.isLoading ? (
          <div className="mt-1">
            <Text as="p" data-testid={`contest-board-entry-loading-${entry.id}`} tone="muted" variant="caption">
              {displayString('page.contests.listLoadingOwnEntry')}
            </Text>
          </div>
        ) : null}
      </span>
      <span className="flex shrink-0 items-center gap-1">
        {isMine && canWithdraw ? <WithdrawEntryButton contest={contest} entryId={entry.id} entryName={entry.name} /> : null}
        {isMine && canWithdraw && !editsFromIcon ? (
          <Button
            aria-label={displayString('page.contests.listEditEntryOf', { name: entry.name })}
            asChild
            data-action="edit-picks"
            data-testid={`contest-board-edit-entry-${entry.id}`}
            size="icon"
            variant="icon"
          >
            <Link title={displayString('page.contests.listEditPicksAndName')} to={entryPath}>
              <Pencil aria-hidden size={16} />
            </Link>
          </Button>
        ) : null}
      </span>
    </div>
  );

  return (
    <Tile
      className={cn('overflow-clip', isMine ? 'border-primary/40' : undefined)}
      data-entry-id={entry.id}
      data-mine={isMine || undefined}
      data-testid={`contest-board-entry-${entry.id}`}
      padding="none"
      variant="subtle"
    >
      {isMine && ownQuery.isError ? (
        <ErrorState
          body={displayString('page.contests.listLoadOwnEntryFailed')}
          onRetry={() => void ownQuery.refetch()}
          size="inline"
          testId={`contest-board-entry-failed-${entry.id}`}
        />
      ) : null}
      {isMine && opensToPicks(contest) ? (
        <ExpandableRow
          isOpen={isOpen}
          label={displayString('page.contests.listPicksFor', { name: entry.name })}
          look="bar"
          onToggle={onToggle}
          rowTestId={`contest-board-entry-bar-${entry.id}`}
          summary={summary}
          toggleTestId={`contest-board-toggle-${entry.id}`}
        >
          {contest.contestType === ContestType.PICK_EM ? (
            currentSlot?.sportEventId ? <PickEmEntryPicks contest={contest} entryId={entry.id} slot={{ ...currentSlot, sportEventId: currentSlot.sportEventId }} /> : null
          ) : (
            own ? <EntryLineupPicks entryId={entry.id} lineupValue={own.lineupValue} noun={contestRosterParticipantNoun(contest)} picks={picksInEvent(own, currentEventId)} /> : null
          )}
        </ExpandableRow>
      ) : (
        <div className="bg-muted px-4 py-3" data-testid={`contest-board-entry-bar-${entry.id}`}>{summary}</div>
      )}
    </Tile>
  );
}

/**
 * The Entries list before anyone has entered (#1768): "No entries yet", and while entries are
 * open the Home hero's countdown to their close with its own Make your picks (Join the draw where
 * the draw deals the picks, #2698), so the first to arrive has a next step in the middle of the page.
 */
function NoEntriesYet({
  canCreateEntry,
  closesAt,
  contest,
  leagueCode,
  membersPick,
}: {
  canCreateEntry: boolean;
  /** Whether the contest's members choose their picks, as the API says; false for a draw. */
  membersPick: boolean;
  /** When entries close, the contest's lock (#3079); null once they have, or for a contest with no lock yet. */
  closesAt: string | null;
  contest: Pick<ContestDetailDto, 'id' | 'leagueId'>;
  leagueCode: string;
}) {
  const now = useMinuteClock();
  return (
    <EmptyState
      action={closesAt ? (
        <div className="flex flex-col items-start gap-3">
          <div className="space-y-1">
            <Countdown label={displayString('page.contests.listEntriesCloseIn')} now={now} testId="contest-board-countdown" until={closesAt} />
            <Text tone="muted" variant="caption">{displayString('page.contests.listUntilEntriesClose')}</Text>
          </div>
          {canCreateEntry ? (
            <StartEntryButton action={firstEntryAction(membersPick)} contest={contest} label={membersPick ? displayString('page.contests.listMakeYourPicks') : displayString('page.contests.listJoinTheDraw')} leagueCode={leagueCode} testId="contest-board-empty-make-picks" />
          ) : null}
        </div>
      ) : undefined}
      testId="contest-board-no-entries"
      title={displayString('page.contests.listNoEntriesYet')}
    />
  );
}

/**
 * A contest's page while entries are open (#1739): the entries laid out like the leaderboard,
 * names only. Other teams' entries are listed once submitted (the server leaves their drafts
 * out); the viewer's own come first, highlighted, open to their picks, with ✎ to the pick screen.
 * The header's button starts another entry straight on its pick screen while more are allowed;
 * once the contest is full a notice stands there instead. A link naming one of the viewer's own
 * entries (`?entry=`, #1762) opens it and scrolls to it; another team's id does nothing, since
 * their picks are hidden until the contest locks.
 */
export function ContestEntryListPage() {
  const logger = getLogger().child({ feature: 'contest-page' });
  const { contestId = '' } = useParams<{ contestId: string }>();
  const { locale } = useDisplayPreferences();

  const contestQuery = useLiveContestQuery(contestId, () => contestEntryReads(contestId));
  const contestEntriesQuery = useContestEntriesQuery(contestId);
  const { leagueCode, viewer } = useContestLeague(contestQuery.data?.leagueId || undefined);
  // Which entries are the viewer's is the contest answer's to say (`myEntryIds`): the list holds names alone.
  const myEntryIds = contestQuery.data?.myEntryIds ?? [];
  const openRows = useOpenEntryRows(myEntryIds);
  const linkedEntry = useLinkedEntry();
  const landOn = useLandOnEntry();
  // Each covered slot's status is kept on its entry slot (#713, 18.A0): an entry's status is the current slot's.
  const currentCoveredSlot = contestQuery.data ? currentSlot(contestQuery.data) : null;
  const currentEvent = contestQuery.data ? eventOfCurrentSlot(contestQuery.data) : null;
  const currentEventId = currentEvent?.sportEventId;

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
  const expandableIds = opensToPicks(contest) ? myEntryIds : [];
  const linkedMineId = myEntryIds.find((entryId) => entryId === linkedEntry.entryId) ?? null;
  // A squares board lands on its own linked entry once its boxes load.
  landOn(contest.contestType === ContestType.SQUARES ? null : linkedMineId, () => {
    if (linkedMineId !== null && expandableIds.includes(linkedMineId)) {
      openRows.open(linkedMineId);
    }
  });
  const isSetUp = contest.status === ContestStatus.DRAFT;
  // Whether the viewer manages the contest is the API's answer (#2873): its commissioners and root admins.
  const canManage = contest.canManage;
  const listedCount = formatNumber(entries.length, locale);
  const countFigure = entryCap === null
    ? listedCount
    : displayString('page.contests.listCountOfCap', { entered: listedCount, cap: formatPlanLimit(entryCap, locale) });

  return (
    <ContestPageFrame
      actions={isSetUp && canManage ? (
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
      ) : null}
      contest={contest}
      headerTestId="contest-page-header"
      leagueCode={leagueCode}
      summary={(
        <>
          <span className="inline-flex items-center" data-testid="contest-page-summary">
            {formatContestTypeName(contest.contestType)}
            <HelpTip
              className="-my-2"
              label={displayString('page.contests.listHowFormatWorks', { format: formatContestTypeName(contest.contestType) })}
              learnMore={{ label: displayString('page.contests.listHowToPlay'), to: buildHowToPlayFormatPath(contest.sportUrlSegment, contest.contestType) }}
              testId="contest-how-to-play"
            >
              {displayString('page.contests.listHowFormatPlayed', { format: formatContestTypeName(contest.contestType) })}
            </HelpTip>
          </span>
          {schedule ? (
            <span data-testid="contest-page-schedule">
              <span data-testid="contest-page-starts">
                {displayString('page.contests.listStarts')} <DateDisplay tone="inherit" value={schedule.startsAt} />
              </span>
              {schedule.endsAt ? (
                <span data-testid="contest-page-ends">
                  {' · '}{displayString('page.contests.listEnds')} <DateDisplay tone="inherit" value={schedule.endsAt} />
                </span>
              ) : null}
            </span>
          ) : null}
          {/* The list's own rows, counted once it is here. Nobody can enter a contest being set up, so it has no count to give. */}
          {isSetUp || !entryList ? null : <span data-testid="contest-board-total-count">{displayString('page.contests.listEnteredCount', { entered: countFigure })}</span>}
        </>
      )}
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
        contest.contestType === ContestType.SQUARES ? (
          <ContestEntryListSquaresPendingSection />
        ) : null
      ) : contest.contestType === ContestType.SQUARES ? (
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
      <SectionCard bare testId="contest-board-entries-section" title={displayString('page.contests.listEntries')}>
        {expandableIds.length > 0 ? (
          <div className="flex justify-end">
            <EntryDetailsToggle
              allOpen={openRows.allOpen(expandableIds)}
              onToggle={(open) => openRows.setAll(expandableIds, open)}
              testId="contest-board-toggle-all"
            />
          </div>
        ) : null}
        <div className="space-y-3" data-testid="contest-board-entries">
          {contestEntriesQuery.isLoading ? (
            <LoadingState rows={3} body={displayString('page.contests.listLoadingEntries')} />
          ) : contestEntriesQuery.isError ? (
            <ErrorState body={displayString('page.contests.listLoadEntriesFailed')} onRetry={() => void contestEntriesQuery.refetch()} />
          ) : entries.length === 0 ? (
            <NoEntriesYet
              canCreateEntry={canCreateEntry}
              closesAt={entriesOpen ? contest.locksAt ?? null : null}
              contest={contest}
              leagueCode={leagueCode}
              membersPick={contest.membersPick}
            />
          ) : (
            entries.map((entry) => (
              <EntryRow
                canWithdraw={canWithdraw}
                contest={contest}
                currentEventId={currentEventId}
                currentSlot={currentCoveredSlot}
                entry={entry}
                isMine={myEntryIds.includes(entry.id)}
                isOpen={openRows.isOpen(entry.id)}
                key={entry.id}
                leagueCode={leagueCode}
                onToggle={() => {
                  // Closing the linked entry drops it from the address, so a reload doesn't open it again.
                  if (entry.id === linkedMineId && openRows.isOpen(entry.id)) {
                    linkedEntry.clear();
                  }
                  openRows.toggle(entry.id);
                }}
              />
            ))
          )}
        </div>
      </SectionCard>
      )}
    </ContestPageFrame>
  );
}
