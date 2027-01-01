import { useState, type ReactNode } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { displayString } from '@poolmaster/contract/display-strings';
import { SlotKind } from '@poolmaster/contract';
import type { ContestDetailDto, ContestEntryStandingSummaryDto, PickEmLeaderboardResponse, SurvivorLeaderboardResponse } from '@/lib/api';
import { ContestSlotSwitcher } from './contest-event-switcher';
import { eventOfSlot } from './contest-events';
import { isMySquadsEntry, toBoardRow } from './leaderboard-columns';
import { LeaderboardEntryRows } from './leaderboard-entry-rows';
import { LeaderboardFrame } from './leaderboard-kit';
import { useContestLeague } from './use-contest-league';
import { bothReads, useLeaderboardFallback } from './use-leaderboard-fallback';

/** A board shown by week, or by round in a playoff. */
type WeeklyBoard = PickEmLeaderboardResponse | SurvivorLeaderboardResponse;

/** What a contest type says of its own on its weekly board. */
interface WeeklyBoardWords {
  /** The contest's rules, under its name. */
  summary: ReactNode;
  /** The lines above the rows, given whether a week has started. */
  notes: (isUnderWay: boolean) => ReactNode;
  /** What a row says under the entry's name. */
  noteOf: (entry: ContestEntryStandingSummaryDto) => ReactNode;
  /** A row's total as the winners' banner says it. */
  finalScoreOf: (totalText: string) => string;
  /** What a row's total counts, under it, where the figure alone does not say. */
  totalCaption?: string;
}

/**
 * The leaderboard of a contest played by week, a pick'em's or a survivor's (#4097): the whole board
 * heads the page, its rows are the API's answer to My entries and the search (#3173), and an entry
 * opens on the week shown, the latest under way unless the viewer turns to an earlier one.
 */
export function WeeklyLeaderboard<Board extends WeeklyBoard>({ action, contest, onSearch, search, shownQuery, testId, wholeQuery, wordsOf }: {
  /** The log action of a board that does not load. */
  action: string;
  contest: ContestDetailDto;
  onSearch: (search: string) => void;
  search: string;
  shownQuery: UseQueryResult<Board, unknown>;
  testId: string;
  wholeQuery: UseQueryResult<Board, unknown>;
  wordsOf: (board: Board) => WeeklyBoardWords;
}) {
  // Which week an opened entry shows; null is the server's choice, the latest that has started.
  const [requestedWeekId, setRequestedWeekId] = useState<string | null>(null);
  const { leagueCode, viewer } = useContestLeague(contest.leagueId);
  const mySquadId = viewer.mySquadId;
  const fallback = useLeaderboardFallback(bothReads(wholeQuery, shownQuery), { action, contestId: contest.id });

  if (fallback || !wholeQuery.data || !shownQuery.data) {
    return fallback;
  }

  const board = wholeQuery.data;
  const words = wordsOf(board);
  const shownWeekId = requestedWeekId ?? board.currentWeekId;
  // The weeks come from the board, the page's one repeating read, so a live page sees the next one start (#4095).
  const startedWeekIds = new Set(board.weeks.filter((week) => week.started).map((week) => week.contestSeasonSlotId));
  const slot = contest.coveredSlots.find((covered) => covered.contestSeasonSlotId === shownWeekId);

  return (
    <LeaderboardFrame
      contest={contest}
      finalRows={board.entries.map((entry) => ({
        entryId: entry.id,
        entryName: entry.name,
        isMine: isMySquadsEntry(mySquadId)(toBoardRow(entry)),
        position: entry.position,
        score: entry.totalText === null ? '' : words.finalScoreOf(entry.totalText),
      }))}
      isUnscored={board.standsLevel}
      leagueCode={leagueCode}
      notes={words.notes(startedWeekIds.size > 0)}
      scheduledEvents={board.weeks.map(({ name, status }) => ({ name, status, weekName: null }))}
      summary={words.summary}
    >
      <ContestSlotSwitcher
        eventStartOf={(week) => eventOfSlot(contest, week)?.startDate ?? null}
        label={slot && slot.slotKind !== SlotKind.WEEK ? displayString('word.roundHeading') : displayString('word.week')}
        onChange={setRequestedWeekId}
        slots={contest.coveredSlots.filter((covered) => startedWeekIds.has(covered.contestSeasonSlotId))}
        testId={`${testId}-week-switcher`}
        value={shownWeekId ?? ''}
      />
      <LeaderboardEntryRows
        contest={contest}
        emptyMessage={displayString('page.contests.lbNoWeekSubmitted')}
        entries={board.entries}
        leagueCode={leagueCode}
        mySquadId={mySquadId}
        note={words.noteOf}
        onSearch={onSearch}
        search={search}
        shownEntries={shownQuery.data.entries}
        slot={slot}
        totalCaption={words.totalCaption}
      />
    </LeaderboardFrame>
  );
}
