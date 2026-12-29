import { eventNameLabel, displayString } from '@poolmaster/contract/display-strings';
import { Trophy } from 'lucide-react';
import { useState } from 'react';
import { useParams } from 'react-router';
import type { ContestLeaderboardEventDto } from '@/lib/api';
import {
  Button,
  Chip,
  EmptyState,
  ErrorState,
  ExpandableRow,
  Input,
  LoadingState,
  PendingPage,
  Switch,
  Text,
  Tile,
  cn,
  formatDateTimeDisplay,
  useDisplayPreferences,
} from '@/features/shared/ui';
import {
  buildLeaderboardView,
  type LeaderboardEntryRow,
} from './contest-leaderboard';
import { ContestType, SportEventStatus } from '@poolmaster/contract';
import { BracketLeaderboard } from './bracket-leaderboard';
import { PickEmLeaderboard } from './pick-em-leaderboard';
import { SquaresLeaderboard } from './squares-pages';
import { SurvivorLeaderboard } from './survivor-leaderboard';
import { leaderboardReads, useContestLeaderboardQuery } from './use-contest-leaderboard';
import { useContestLeague } from './use-contest-league';
import { useLiveContestQuery } from './use-contest-query';
import { isMySquadsEntry } from './leaderboard-columns';
import { contestRosterParticipantNoun } from './contest-sport';
import { LineupColumnHeads, LineupColumns, LineupPickRow } from './lineup-table';
import type { LeaderboardDetailColumn } from './scoring-family-ui/types';
import { LeaderboardFrame, LeaderboardSection } from './leaderboard-kit';
import { EntryDetailsPeek } from './entry-details-peek';
import { MineMarker } from './mine-marker';
import { MyEntriesToggle } from './my-entries-toggle';
import { useMyEntriesFilter } from './use-my-entries-filter';
import { EntryDetailsToggle } from './entry-details-toggle';
import { useOpenEntryRows } from './use-open-entry-rows';
import { useLandOnEntry, useLinkedEntry } from './use-linked-entry';
import { bothReads, useLeaderboardFallback } from './use-leaderboard-fallback';
import { ContestEventSwitcher } from './contest-event-switcher';
import { useEventRoundNames } from './use-bracket-round-label';

/**
 * The member-facing contest leaderboard (#110, #111, #112).
 *
 * A contest's page once it is live or final (#1739); before then the same address lists its
 * entries (`ContestEntryListPage`). Nothing about how an
 * entry was drafted appears here — no tier, price, rank, odds or category — which is what
 * makes the view format-agnostic: a tiered pool and a budget pool render identically,
 * because "N golfers, M counting" is all a leaderboard is about. The columns after the total are
 * the scoring family's (`SCORING_FAMILY_UI`), and every word for a participant or a round is the
 * sport definition's.
 *
 * Once the contest is COMPLETED the same endpoint serves the standings frozen at settlement,
 * so there is no separate final mode to render. A bracket contest's board is its own
 * (`BracketLeaderboard`, #721), and so are a pick'em contest's season board (`PickEmLeaderboard`,
 * #718), a survivor contest's (`SurvivorLeaderboard`, #719) and a squares contest's grid
 * (`SquaresLeaderboard`, #711): an entry there is its picks of games or its boxes, not a lineup.
 */

/** An unscored total or place. */
const NO_SCORE = '—';

/**
 * An entry's bar: pinned to the left, as wide as the visible board while the columns under it
 * scroll (`LineupColumns`). An entry's tile has a 1px border on each side.
 */
const VISIBLE_WIDTH = 'sticky left-0 w-[calc(100cqw-2px)]';

function EntryBlock({
  entry,
  boardEvents,
  columns,
  isCollapsed,
  isMine,
  league,
  onStatsChange,
  onToggle,
  showStats,
}: {
  entry: LeaderboardEntryRow;
  /** The contest's league, for the entry's (i) peek at its team. */
  league: { code: string; id: string };
  /** The board's events by id when the contest covers several, for the per-event line; else null. */
  boardEvents: ReadonlyMap<string, ContestLeaderboardEventDto> | null;
  columns: readonly LeaderboardDetailColumn[];
  isCollapsed: boolean;
  isMine: boolean;
  /** Flips the entry's Stats switch; absent on a board whose picks have no stat lines. */
  onStatsChange: ((on: boolean) => void) | null;
  onToggle: () => void;
  /** Whether the entry's Stats switch is on: each pick's stat line shows under its name. */
  showStats: boolean;
}) {
  const picks = entry.picks.length === 0 ? (
    <p className="px-4 py-3 text-sm text-muted-foreground">
      {displayString('page.contests.boardNoScoredPicks')}
    </p>
  ) : (
    <div className="divide-y divide-border">
      {entry.picks.map((pick) => (
        <LineupPickRow columns={columns} entryId={entry.entryId} key={pick.pickId} pick={pick} showStats={showStats} />
      ))}
    </div>
  );
  return (
    <Tile
      // `clip`, not `hidden`: a hidden overflow would make the tile the scroll box its pinned parts stick to.
      className={cn('overflow-clip', isMine ? 'border-primary/40' : undefined)}
      data-entry-id={entry.entryId}
      data-mine={isMine || undefined}
      data-testid={`contest-leaderboard-entry-${entry.entryId}`}
      padding="none"
      variant="subtle"
    >
      {/* #389: the grey entry bar opens and closes its own participant rows; the entry's (i) (#1564) sits above it. */}
      <ExpandableRow
        isOpen={!isCollapsed}
        label={displayString('page.contests.boardPicksFor', { name: entry.entryName })}
        look="bar"
        rowClassName={VISIBLE_WIDTH}
        rowTestId={`contest-leaderboard-entry-bar-${entry.entryId}`}
        onToggle={onToggle}
        summary={
          // One line on a phone too: the name side wraps within itself, the switch and total stay put.
          <div className="flex items-center justify-between gap-3">
            <span className="block min-w-0">
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span
                  className="text-sm font-semibold text-muted-foreground"
                  data-testid={`contest-leaderboard-position-${entry.entryId}`}
                >
                  {entry.displayPosition ?? NO_SCORE}
                </span>
                <span className="flex items-center">
                  <span className="font-medium text-foreground">{entry.entryName}</span>
                  <EntryDetailsPeek
                    className="-my-2"
                    entryName={entry.entryName}
                    leagueCode={league.code}
                    leagueId={league.id}
                    squadId={entry.squadId}
                    testId={`contest-leaderboard-entry-peek-${entry.entryId}`}
                  />
                </span>
                {isMine ? <MineMarker /> : null}
              </span>
              {boardEvents && entry.events.length > 0 ? (
                <span className="mt-1 block text-xs text-muted-foreground" data-testid={`contest-leaderboard-events-${entry.entryId}`}>
                  {entry.events.map((event, index) => (
                    <span key={event.sportEventId}>
                      {index > 0 ? ' · ' : null}
                      {displayString('page.contests.boardEventResult', { event: eventLabelOf(boardEvents.get(event.sportEventId)), position: event.displayPosition ?? NO_SCORE, total: event.total ?? NO_SCORE })}
                      {/* A final event's first place won it (#714): each major has its own winner. */}
                      {event.position === 1 && boardEvents.get(event.sportEventId)?.status === SportEventStatus.COMPLETED ? (
                        <Trophy
                          aria-label={displayString('page.contests.boardEventWinner')}
                          className="ml-1 inline text-primary"
                          data-testid={`contest-leaderboard-event-winner-${event.sportEventId}-${entry.entryId}`}
                          size={12}
                        />
                      ) : null}
                    </span>
                  ))}
                </span>
              ) : null}
            </span>
            <span className="flex flex-none items-center gap-3">
              {onStatsChange ? (
                // #1747 — one switch per entry turns on every pick's stat line at once.
                <span className="flex items-center gap-2">
                  <Switch
                    checked={showStats}
                    label={displayString('page.contests.boardStatsFor', { name: entry.entryName })}
                    onCheckedChange={onStatsChange}
                    testId={`contest-leaderboard-stats-${entry.entryId}`}
                  />
                  <Text aria-hidden as="span" className="hidden sm:inline" size="xs" variant="label">{displayString('page.contests.boardStats')}</Text>
                </span>
              ) : null}
              <span
                className="score-total text-foreground"
                data-testid={`contest-leaderboard-total-${entry.entryId}`}
              >
                {entry.total ?? NO_SCORE}
              </span>
            </span>
          </div>
        }
        toggleTestId={`contest-leaderboard-entry-toggle-${entry.entryId}`}
      >
        {picks}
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

  // #112 — the same cadence the contest board polls entries on, driven by the same predicate.
  // The contest above is read again when its status check or this board says its status changed
  // (#4095), so this starts when play starts and stops when the contest settles, and each status
  // change reads the leaderboard once more, which is how the final standings land.
  // A bracket (#721), a pick'em contest (#718) and a survivor contest (#719) have their own boards; the roster board waits
  // for the contest to say which it is, since it refuses a prediction contest.
  const contestType = contestQuery.data?.contestType;
  const isBracket = contestType === ContestType.BRACKET;
  const isPickEm = contestType === ContestType.PICK_EM;
  const isSurvivor = contestType === ContestType.SURVIVOR;
  const isSquares = contestType === ContestType.SQUARES;
  const isRosterBoard = contestQuery.data !== undefined && !isBracket && !isPickEm && !isSurvivor && !isSquares;
  // The whole board heads the page (its columns, the winners banner, whether the viewer has an
  // entry to narrow to); the rows are the API's answer to My entries and the search (#3173). With
  // neither asked, the two are one read.
  const leaderboardQuery = useContestLeaderboardQuery(contestId, contestQuery.data?.status, {
    enabled: isRosterBoard,
    sportEventId: requestedEventId,
  });
  const shownQuery = useContestLeaderboardQuery(contestId, contestQuery.data?.status, {
    enabled: isRosterBoard,
    sportEventId: requestedEventId,
    mine: myEntriesFilter.isOn,
    search,
  });
  const { leagueCode, viewer } = useContestLeague(contestQuery.data?.leagueId);
  // #389, #1739 — the viewer's own entries start open and everyone else's closed.
  const mySquadId = viewer.mySquadId;
  const myEntryIds = leaderboardQuery.data?.entries
    .filter((entry) => mySquadId !== null && entry.squadId === mySquadId)
    .map((entry) => entry.entryId) ?? [];
  const openRows = useOpenEntryRows(myEntryIds);
  // #1747 — which entries show their picks' stat lines: the viewer's own start on, as they start open.
  const statsRows = useOpenEntryRows(myEntryIds);
  // #1748 — a team-picks board describes each team's games as each pick's knockout block gives them (#3140).
  const shownEventId = leaderboardQuery.data?.sportEventId ?? '';
  const rounds = useEventRoundNames(shownEventId);
  const roundName = rounds.nameOfRound;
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
  const viewOptions = {
    roundName,
    formatStart: (startsAt: string) => formatDateTimeDisplay(startsAt, displayPreferences),
  };
  const view = buildLeaderboardView(leaderboardQuery.data, viewOptions, { roundName });
  // A narrowed answer kept from another event while this one's loads shows no rows yet.
  const shownEntries = shownQuery.data.sportEventId === leaderboardQuery.data.sportEventId
    ? buildLeaderboardView(shownQuery.data, viewOptions, { roundName }).entries
    : [];
  const participantNoun = contestRosterParticipantNoun(contest);
  const hasStatLines = view.entries.some((entry) => entry.picks.some((pick) => pick.statLine));
  // The events come from the board, the page's one repeating read, so a live page sees the next
  // one revealed, won or cancelled (#4095).
  const { events } = leaderboardQuery.data;
  const boardEvents = events.length > 1 ? new Map(events.map((event) => [event.sportEventId, event])) : null;

  // #1740 — the counting rule shows once, in the header, rather than on every entry's bar. M is
  // what a full entry holds under the contest's rules, so a short entry cannot shrink it; where
  // the server cannot know M yet, the header says nothing rather than guess.
  const { count: countedPicks, pickCount } = leaderboardQuery.data.countingRule;
  const countingRule = pickCount !== null && countedPicks < pickCount
    ? displayString('page.contests.boardCountingRule', { counted: countedPicks, total: pickCount, participants: participantNoun.many })
    : null;

  const allEntryIds = view.entries.map((entry) => entry.entryId);
  const openEntryIds = allEntryIds.filter(openRows.isOpen);
  // #1750 — the switch is offered when the whole board holds one of the viewer's entries; the API
  // answers the entries My entries and the search keep, each at its real place (#3173).
  const hasMine = view.entries.some(isMySquadsEntry(mySquadId));
  const matchingEntries = shownEntries;
  const linkedIndex = matchingEntries.findIndex((entry) => entry.entryId === linkedEntry.entryId);
  landOn(linkedIndex >= 0 ? linkedEntry.entryId : null, () => {
    openRows.open(matchingEntries[linkedIndex].entryId);
  });

  return (
    <LeaderboardFrame
      contest={contest}
      isUnscored={view.isUnscored}
      finalRows={view.entries.map((entry) => ({
        entryName: entry.entryName,
        isMine: isMySquadsEntry(mySquadId)(entry),
        position: entry.position ?? null,
        score: entry.total ?? '',
      }))}
      leagueCode={leagueCode}
      notes={view.currentRoundLabel ? (
        <Chip data-testid="contest-leaderboard-round-cue" tone="info">
          {view.currentRoundLabel}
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
        value={leaderboardQuery.data.sportEventId}
      />

      <LeaderboardSection>
        {view.entries.length > 0 ? (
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
            <div className="flex flex-wrap items-center gap-3">
              {hasStatLines ? (
                // #1747 — every opened entry's Stats switch at once; with every one on, it turns them off.
                <Button
                  data-testid="contest-leaderboard-toggle-all-stats"
                  disabled={openEntryIds.length === 0}
                  onClick={() => statsRows.setAll(openEntryIds, !statsRows.allOpen(openEntryIds))}
                  size="sm"
                  variant="secondary"
                >
                  {statsRows.allOpen(openEntryIds) ? displayString('page.contests.boardHideAllStats') : displayString('page.contests.boardShowAllStats')}
                </Button>
              ) : null}
              <EntryDetailsToggle
                allOpen={openRows.allOpen(allEntryIds)}
                onToggle={(open) => openRows.setAll(allEntryIds, open)}
                testId="contest-leaderboard-toggle-all"
              />
            </div>
          </div>
        ) : null}
        <LineupColumns contentTestId="contest-leaderboard-board-content" testId="contest-leaderboard-board">
          <LineupColumnHeads columns={view.detailColumns} participant={participantNoun.one} />

          <div className="space-y-3" data-testid="contest-leaderboard-entries">
            {view.entries.length === 0 ? (
              <EmptyState body={displayString('page.contests.boardNoEntries')} />
            ) : matchingEntries.length === 0 ? (
              <EmptyState body={displayString('page.contests.boardNoMatch')} testId="contest-leaderboard-no-match" />
            ) : (
              matchingEntries.map((entry) => (
                <EntryBlock
                  entry={entry}
                  boardEvents={boardEvents}
                  columns={view.detailColumns}
                  isCollapsed={!openRows.isOpen(entry.entryId)}
                  isMine={isMySquadsEntry(mySquadId)(entry)}
                  key={entry.entryId}
                  league={{ code: leagueCode, id: contest.leagueId }}
                  onStatsChange={hasStatLines ? (on) => {
                    // Turning stats on for a closed entry opens it, so the stats show.
                    statsRows.setAll([entry.entryId], on);
                    if (on) {
                      openRows.open(entry.entryId);
                    }
                  } : null}
                  onToggle={() => {
                    // Closing the linked entry drops it from the address, so a reload doesn't open it again.
                    if (entry.entryId === linkedEntry.entryId && openRows.isOpen(entry.entryId)) {
                      linkedEntry.clear();
                    }
                    openRows.toggle(entry.entryId);
                  }}
                  showStats={statsRows.isOpen(entry.entryId)}
                />
              ))
            )}
          </div>
        </LineupColumns>
        {view.footnote ? (
          <p className="text-xs text-muted-foreground" data-testid={view.footnote.testId}>
            {view.footnote.text}
          </p>
        ) : null}
        {view.entries.some((entry) => entry.picks.some((pick) => pick.isDropped)) ? (
          <Text as="p" data-testid="contest-leaderboard-dropped-note" size="xs" tone="muted" variant="meta">
            {displayString('page.contests.leaderboardDroppedNote')}
          </Text>
        ) : null}
      </LeaderboardSection>
    </LeaderboardFrame>
  );
}

/** An entry's event as its leaderboard row names it: its name (#2314), or the word for an event the board does not list. */
function eventLabelOf(event: ContestLeaderboardEventDto | undefined): string {
  return event === undefined ? displayString('page.contests.switcherEvent') : eventNameLabel(event);
}
