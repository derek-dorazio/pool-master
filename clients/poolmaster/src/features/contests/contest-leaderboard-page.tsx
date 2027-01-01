import { displayString } from '@poolmaster/contract/display-strings';
import { useState } from 'react';
import { useParams } from 'react-router';
import {
  Chip,
  ErrorState,
  LoadingState,
  PendingPage,
  formatDateTimeDisplay,
  useDisplayPreferences,
} from '@/features/shared/ui';
import { ContestType } from '@poolmaster/contract';
import { formatCurrentRoundLabel } from './contest-leaderboard-rounds';
import { BracketLeaderboard } from './bracket-leaderboard';
import { PickEmLeaderboard } from './pick-em-leaderboard';
import { SquaresLeaderboard } from './squares-pages';
import { SurvivorLeaderboard } from './survivor-leaderboard';
import { leaderboardReads, useContestLeaderboardQuery } from './use-contest-leaderboard';
import { useContestLeague } from './use-contest-league';
import { useLiveContestQuery } from './use-contest-query';
import { isMySquadsEntry, toBoardRow } from './leaderboard-columns';
import { contestRosterParticipantNoun } from './contest-sport';
import { LeaderboardEntryRows } from './leaderboard-entry-rows';
import { LeaderboardFrame } from './leaderboard-kit';
import { useMyEntriesFilter } from './use-my-entries-filter';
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

export function ContestLeaderboardPage() {
  const displayPreferences = useDisplayPreferences();
  const { contestId = '' } = useParams<{ contestId: string }>();

  const [search, setSearch] = useState('');
  const myEntriesFilter = useMyEntriesFilter();
  // Which event's picks the board shows (#713); null is the server's choice, its latest revealed.
  const [requestedEventId, setRequestedEventId] = useState<string | null>(null);

  const { contestQuery } = useLiveContestQuery(contestId, () => leaderboardReads(contestId));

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

  return (
    <LeaderboardFrame
      contest={contest}
      isUnscored={board.standsLevel}
      finalRows={board.entries.map((entry) => ({
        entryId: entry.id,
        entryName: entry.name,
        isMine: isMySquadsEntry(mySquadId)(toBoardRow(entry)),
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

      <LeaderboardEntryRows
        contest={contest}
        emptyMessage={displayString('page.contests.boardNoEntries')}
        entries={board.entries}
        leagueCode={leagueCode}
        mySquadId={mySquadId}
        onSearch={setSearch}
        search={search}
        shownEntries={shownQuery.data.entries}
        slot={shownSlot}
      />
    </LeaderboardFrame>
  );
}
