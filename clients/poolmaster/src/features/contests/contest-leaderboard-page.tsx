import { displayString } from '@poolmaster/contract/display-strings';
import { useState } from 'react';
import { useParams } from 'react-router';
import type { ContestDetailDto, ContestEntryStandingSummaryDto } from '@/lib/api';
import {
  Chip,
  EmptyState,
  ErrorState,
  ExpandableRow,
  Input,
  LoadingState,
  PendingPage,
  Text,
  Tile,
  cn,
  formatDateTimeDisplay,
  useDisplayPreferences,
} from '@/features/shared/ui';
import { ContestType } from '@poolmaster/contract';
import type { ContestCoveredSlot } from './contest-events';
import { formatCurrentRoundLabel } from './contest-leaderboard-rounds';
import { OpenedLeaderboardRow } from './opened-leaderboard-row';
import { BracketLeaderboard } from './bracket-leaderboard';
import { PickEmLeaderboard } from './pick-em-leaderboard';
import { SquaresLeaderboard } from './squares-pages';
import { SurvivorLeaderboard } from './survivor-leaderboard';
import { leaderboardReads, useContestLeaderboardQuery } from './use-contest-leaderboard';
import { useContestLeague } from './use-contest-league';
import { useLiveContestQuery } from './use-contest-query';
import { isMySquadsEntry, toBoardRow } from './leaderboard-columns';
import { contestRosterParticipantNoun } from './contest-sport';
import { LeaderboardFrame, LeaderboardSection } from './leaderboard-kit';
import { EntryDetailsPeek } from './entry-details-peek';
import { MineMarker } from './mine-marker';
import { MyEntriesToggle } from './my-entries-toggle';
import { useMyEntriesFilter } from './use-my-entries-filter';
import { useOpenEntryRows } from './use-open-entry-rows';
import { useLandOnEntry, useLinkedEntry } from './use-linked-entry';
import { bothReads, useLeaderboardFallback } from './use-leaderboard-fallback';
import { ContestEventSwitcher } from './contest-event-switcher';
import { useEventRoundNames } from './use-bracket-round-label';

/**
 * The member-facing contest leaderboard (#110, #111, #112).
 *
 * A contest's page once it is live or final (#1739); before then the same address lists its
 * entries (`ContestEntryListPage`). A row is an entry's place and total and nothing of its picks
 * (#4097), so a tiered pool, a budget pool, a random draw and a Clutch Card read the same;
 * opening a row reads that entry's picks alone (`OpenedLeaderboardRow`).
 *
 * Once the contest is COMPLETED the same endpoint serves the standings frozen at settlement,
 * so there is no separate final mode to render. A bracket contest's board is its own
 * (`BracketLeaderboard`, #721), and so are a pick'em contest's season board (`PickEmLeaderboard`,
 * #718), a survivor contest's (`SurvivorLeaderboard`, #719) and a squares contest's grid
 * (`SquaresLeaderboard`, #711): an entry there is its picks of games or its boxes, not a lineup.
 */

/** An unscored total or place. */
const NO_SCORE = '—';

function EntryBlock({
  contest,
  entry,
  isMine,
  isOpen,
  leagueCode,
  onToggle,
  slot,
}: {
  contest: ContestDetailDto;
  entry: ContestEntryStandingSummaryDto;
  isMine: boolean;
  isOpen: boolean;
  leagueCode: string;
  onToggle: () => void;
  /** The covered slot whose picks an opened row shows. */
  slot: ContestCoveredSlot | undefined;
}) {
  return (
    <Tile
      className={cn('overflow-clip', isMine ? 'border-primary/40' : undefined)}
      data-entry-id={entry.id}
      data-mine={isMine || undefined}
      data-testid={`contest-leaderboard-entry-${entry.id}`}
      padding="none"
      variant="subtle"
    >
      {/* #389: the grey entry bar opens and closes its own participant rows; the entry's (i) (#1564) sits above it. */}
      <ExpandableRow
        isOpen={isOpen}
        label={displayString('page.contests.boardPicksFor', { name: entry.name })}
        look="bar"
        rowTestId={`contest-leaderboard-entry-bar-${entry.id}`}
        onToggle={onToggle}
        summary={
          // One line on a phone too: the name side wraps within itself, the total stays put.
          <div className="flex items-center justify-between gap-3">
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <Text data-testid={`contest-leaderboard-position-${entry.id}`} tone="muted" weight="semibold">{entry.displayPosition ?? NO_SCORE}</Text>
              <span className="flex items-center">
                <Text size="inherit" weight="medium">{entry.name}</Text>
                <EntryDetailsPeek
                  className="-my-2"
                  entryName={entry.name}
                  leagueCode={leagueCode}
                  leagueId={contest.leagueId}
                  squadId={entry.squad.id}
                  testId={`contest-leaderboard-entry-peek-${entry.id}`}
                />
              </span>
              {isMine ? <MineMarker /> : null}
            </span>
            <span className="score-total flex-none text-foreground" data-testid={`contest-leaderboard-total-${entry.id}`}>
              {entry.totalText ?? NO_SCORE}
            </span>
          </div>
        }
        toggleTestId={`contest-leaderboard-entry-toggle-${entry.id}`}
      >
        {/* Mounted only while open, so a closed row reads nothing. */}
        {isOpen && slot ? <OpenedLeaderboardRow contest={contest} entryId={entry.id} isMine={isMine} slot={slot} /> : null}
      </ExpandableRow>
    </Tile>
  );
}

export function ContestLeaderboardPage() {
  const displayPreferences = useDisplayPreferences();
  const { contestId = '' } = useParams<{ contestId: string }>();

  const [search, setSearch] = useState('');
  const myEntriesFilter = useMyEntriesFilter();
  // #1762 — an entry a link names (`?entry=`) opens and scrolls into view.
  const linkedEntry = useLinkedEntry();
  const landOn = useLandOnEntry();
  // Which event's picks the board shows (#713); null is the server's choice, its latest revealed.
  const [requestedEventId, setRequestedEventId] = useState<string | null>(null);

  const contestQuery = useLiveContestQuery(contestId, () => leaderboardReads(contestId));

  // The board says when it is read again (#4097), and the contest above is read again when its
  // status check or this board says its status changed (#4095), so a live page follows the contest
  // to its end, and each status change reads the leaderboard once more, which is how the final
  // standings land.
  // A bracket (#721), a pick'em contest (#718) and a survivor contest (#719) have their own boards; the roster board waits
  // for the contest to say which it is, since it refuses a prediction contest.
  const contestType = contestQuery.data?.contestType;
  const isBracket = contestType === ContestType.BRACKET;
  const isPickEm = contestType === ContestType.PICK_EM;
  const isSurvivor = contestType === ContestType.SURVIVOR;
  const isSquares = contestType === ContestType.SQUARES;
  const isRosterBoard = contestQuery.data !== undefined && !isBracket && !isPickEm && !isSurvivor && !isSquares;
  // The whole board heads the page (the winners banner, whether the viewer has an
  // entry to narrow to); the rows are the API's answer to My entries and the search (#3173). With
  // neither asked, the two are one read.
  const leaderboardQuery = useContestLeaderboardQuery(contestId, {
    enabled: isRosterBoard,
    sportEventId: requestedEventId,
  });
  const shownQuery = useContestLeaderboardQuery(contestId, {
    enabled: isRosterBoard,
    sportEventId: requestedEventId,
    mine: myEntriesFilter.isOn,
    search,
  });
  const { leagueCode, viewer } = useContestLeague(contestQuery.data?.leagueId);
  const mySquadId = viewer.mySquadId;
  // Every row starts closed, the viewer's own too (#4097): opening one reads its picks.
  const openRows = useOpenEntryRows([]);
  // Only a board that says a round names one, so no other reads them.
  const currentRound = leaderboardQuery.data?.currentRound ?? null;
  const rounds = useEventRoundNames(currentRound === null ? '' : leaderboardQuery.data?.sportEventId ?? '');
  // The board waits for its event's round names, so its round never shows as "Round N" first (#2200).
  const leaderboardFallback = useLeaderboardFallback(
    {
      ...bothReads(leaderboardQuery, shownQuery),
      isLoading: leaderboardQuery.isLoading || shownQuery.isLoading || rounds.isLoading,
    },
    { action: 'contestLeaderboard.load.failed', contestId },
  );

  if (contestQuery.isLoading) {
    return <PendingPage testId="contest-leaderboard-pending"><LoadingState body={displayString('page.contests.boardLoading')} /></PendingPage>;
  }

  if (contestQuery.data && isBracket) {
    return <BracketLeaderboard contest={contestQuery.data} />;
  }
  if (contestQuery.data && isPickEm) {
    return <PickEmLeaderboard contest={contestQuery.data} />;
  }
  if (contestQuery.data && isSurvivor) {
    return <SurvivorLeaderboard contest={contestQuery.data} />;
  }
  if (contestQuery.data && isSquares) {
    return <SquaresLeaderboard contest={contestQuery.data} />;
  }

  if (contestQuery.isError || !contestQuery.data) {
    return (
      <PendingPage testId="contest-leaderboard-pending">
        <ErrorState
          body={displayString('page.contests.boardLoadFailed')}
          onRetry={() => void contestQuery.refetch()}
        />
      </PendingPage>
    );
  }

  if (leaderboardFallback || !leaderboardQuery.data || !shownQuery.data) {
    return leaderboardFallback;
  }

  const contest = contestQuery.data;
  const board = leaderboardQuery.data;
  // The events come from the board, the page's one repeating read, so a live page sees the next
  // one revealed, won or cancelled (#4095).
  const { events } = board;
  // An event's picks are opened on its first covered slot, as its standings are kept (#2016).
  const shownSlot = contest.coveredSlots.find((slot) => slot.sportEventId === board.sportEventId);
  const currentRoundLabel = formatCurrentRoundLabel(currentRound, rounds.nameOfRound);
  const participantNoun = contestRosterParticipantNoun(contest);

  // #1740 — the counting rule shows once, in the header, rather than on every entry's bar. M is
  // what a full entry holds under the contest's rules, so a short entry cannot shrink it; where
  // the server cannot know M yet, the header says nothing rather than guess.
  const { count: countedPicks, pickCount } = board.countingRule;
  const countingRule = pickCount !== null && countedPicks < pickCount
    ? displayString('page.contests.boardCountingRule', { counted: countedPicks, total: pickCount, participants: participantNoun.many })
    : null;

  const isMine = (entry: ContestEntryStandingSummaryDto) => isMySquadsEntry(mySquadId)(toBoardRow(entry));
  // #1750 — the switch is offered when the whole board holds one of the viewer's entries; the API
  // answers the entries My entries and the search keep, each at its real place (#3173).
  const hasMine = board.entries.some(isMine);
  const matchingEntries = shownQuery.data.entries;
  const linkedRow = matchingEntries.find((entry) => entry.id === linkedEntry.entryId);
  landOn(linkedRow?.id ?? null, () => {
    if (linkedRow) openRows.open(linkedRow.id);
  });

  return (
    <LeaderboardFrame
      contest={contest}
      isUnscored={board.standsLevel}
      finalRows={board.entries.map((entry) => ({
        entryName: entry.name,
        isMine: isMine(entry),
        position: entry.position,
        score: entry.totalText ?? '',
      }))}
      leagueCode={leagueCode}
      notes={currentRoundLabel ? (
        <Chip data-testid="contest-leaderboard-round-cue" tone="info">
          {currentRoundLabel}
        </Chip>
      ) : null}
      scheduledEvents={events}
      summary={countingRule ? <span data-testid="contest-leaderboard-counting-rule">{countingRule}</span> : undefined}
      // #246 — an entry's standing is frozen at settlement while each participant's own score
      // stays live, so a late correction can make the two disagree on this very page. Say so
      // rather than let it read as a bug.
      settledNote={displayString('page.contests.boardSettledNote', { when: formatDateTimeDisplay(contest.endsAt, displayPreferences, displayString('page.contests.boardAtEventEnd')) })}
    >
      <ContestEventSwitcher
        events={events.filter((event) => event.isRevealed)}
        onChange={(sportEventId) => {
          setRequestedEventId(sportEventId);
        }}
        testId="contest-leaderboard-event-switcher"
        value={board.sportEventId}
      />

      <LeaderboardSection>
        {board.entries.length > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <Input
                aria-label={displayString('page.contests.boardFindEntry')}
                className="max-w-xs"
                data-testid="contest-leaderboard-search"
                onChange={(event) => setSearch(event.target.value)}
                placeholder={displayString('page.contests.boardFindEntry')}
                type="search"
                value={search}
              />
              {hasMine ? (
                <MyEntriesToggle
                  checked={myEntriesFilter.isOn}
                  onCheckedChange={myEntriesFilter.setOn}
                />
              ) : null}
            </div>
          </div>
        ) : null}
        <div className="space-y-3" data-testid="contest-leaderboard-entries">
          {board.entries.length === 0 ? (
            <EmptyState body={displayString('page.contests.boardNoEntries')} />
          ) : matchingEntries.length === 0 ? (
            <EmptyState body={displayString('page.contests.boardNoMatch')} testId="contest-leaderboard-no-match" />
          ) : (
            matchingEntries.map((entry) => (
              <EntryBlock
                contest={contest}
                entry={entry}
                isMine={isMine(entry)}
                isOpen={openRows.isOpen(entry.id)}
                key={entry.id}
                leagueCode={leagueCode}
                onToggle={() => {
                  // Closing the linked entry drops it from the address, so a reload doesn't open it again.
                  if (entry.id === linkedEntry.entryId && openRows.isOpen(entry.id)) {
                    linkedEntry.clear();
                  }
                  openRows.toggle(entry.id);
                }}
                slot={shownSlot}
              />
            ))
          )}
        </div>
      </LeaderboardSection>
    </LeaderboardFrame>
  );
}
