import { useState, type ReactNode } from 'react';
import { Navigate } from 'react-router';
import { displayString } from '@poolmaster/contract/display-strings';
import { LeaderboardKind, SlotKind, describeSurvivorRules, formatPickEmRulesName } from '@poolmaster/contract';
import type {
  BracketLeaderboardResponse,
  ContestDetailDto,
  ContestEntryStandingSummaryDto,
  ContestLeaderboardResponse,
  PickEmLeaderboardResponse,
  SurvivorLeaderboardResponse,
} from '@/lib/api';
import { buildLeagueContestEntryPath } from '@/features/leagues/league-routing';
import {
  Chip,
  DataGrid,
  OnOffBadge,
  RowActionsMenu,
  SectionCard,
  Text,
  actionOf,
  formatDateTimeDisplay,
  formatNumber,
  useDisplayPreferences,
} from '@/features/shared/ui';
import { ContestEventSwitcher, ContestSlotSwitcher } from '../contest-event-switcher';
import { eventOfSlot } from '../contest-events';
import { formatCurrentRoundLabel } from '../contest-leaderboard-rounds';
import { contestRosterParticipantNoun, contestScoreUnit } from '../contest-sport';
import { MyEntriesToggle } from '../my-entries-toggle';
import { survivorPickLabel, survivorStandingDetail } from '../survivor-board';
import { useEventRoundNames } from '../use-bracket-round-label';
import { useContestLeague } from '../use-contest-league';
import { useEntryPeek } from '../use-entry-peek';
import { bothReads, useLeaderboardFallback, type BoardRead } from '../use-leaderboard-fallback';
import { useLinkedEntry } from '../use-linked-entry';
import { useMyEntriesFilter } from '../use-my-entries-filter';
import { bracketColumns, toBracketRows } from './bracket-columns';
import { EntryRows } from './entry-rows';
import { LeaderboardFrame } from './leaderboard-frame';

/** A board's two reads: the whole board, which heads the page, and the rows the API answers for My entries and a search (#3173). */
interface BoardReads<Kind extends LeaderboardKind, Board> {
  kind: Kind;
  whole: BoardRead<Board>;
  shown: BoardRead<Board>;
}

/** What the viewer searches a board for, which the API answers. The bracket's grid searches its own rows. */
interface BoardSearch {
  search: string;
  onSearch: (search: string) => void;
}

type RosterRead = BoardReads<typeof LeaderboardKind.ROSTER, ContestLeaderboardResponse> & BoardSearch & {
  /** Reads the board on another of the contest's events. */
  onShowEvent: (sportEventId: string) => void;
};
type PickEmRead = BoardReads<typeof LeaderboardKind.PICK_EM, PickEmLeaderboardResponse> & BoardSearch;
type SurvivorRead = BoardReads<typeof LeaderboardKind.SURVIVOR, SurvivorLeaderboardResponse> & BoardSearch;
type BracketRead = BoardReads<typeof LeaderboardKind.BRACKET, BracketLeaderboardResponse>;

/** A ranked board's read, by the kind of board the contest's answer names. */
export type LeaderboardRead = RosterRead | PickEmRead | SurvivorRead | BracketRead;

/** What a board is drawn from: its contest, its read and the viewer's place in the league. */
interface BoardProps<Read extends LeaderboardRead> {
  contest: ContestDetailDto;
  leagueCode: string;
  mySquadId: string | null;
  read: Read;
}

/** Whether an entry is the viewer's: any entry of their team's. */
function isMineFor(mySquadId: string | null) {
  return ({ squad }: Pick<ContestEntryStandingSummaryDto, 'squad'>) => mySquadId !== null && squad.id === mySquadId;
}

/** The total as the API writes it, where the banner has no words to add. */
const asWritten = (totalText: string) => totalText;

/** A contest that picks a lineup: tiered, budget, random draw or a Clutch Card (#110, #111, #112). */
function RosterBoard({ contest, leagueCode, mySquadId, read }: BoardProps<RosterRead>) {
  const displayPreferences = useDisplayPreferences();
  const currentRound = read.whole.data?.currentRound ?? null;
  // Only a board that says a round names one, so no other reads them.
  const rounds = useEventRoundNames(currentRound === null ? '' : read.whole.data?.sportEventId ?? '');
  const both = bothReads(read.whole, read.shown);
  // The board waits for its event's round names, so its round never shows as "Round N" first (#2200).
  const fallback = useLeaderboardFallback({ ...both, isLoading: both.isLoading || rounds.isLoading }, { action: 'contestLeaderboard.load.failed', contestId: contest.id });
  if (fallback || !read.whole.data || !read.shown.data) {
    return fallback;
  }

  const board = read.whole.data;
  const isMine = isMineFor(mySquadId);
  const shownRound = formatCurrentRoundLabel(currentRound, rounds.nameOfRound);
  // #1740 — the counting rule shows once, in the header, rather than on every entry's bar. M is
  // what a full entry holds under the contest's rules, so a short entry cannot shrink it; where
  // the server cannot know M yet, the header says nothing rather than guess.
  const { count: counted, pickCount } = board.countingRule;
  const countingRule = pickCount !== null && counted < pickCount
    ? displayString('page.contests.boardCountingRule', { counted, total: pickCount, participants: contestRosterParticipantNoun(contest).many })
    : null;

  return (
    <LeaderboardFrame
      contest={contest}
      isUnscored={board.standsLevel}
      leagueCode={leagueCode}
      notes={shownRound ? <Chip data-testid="contest-leaderboard-round-cue" tone="info">{shownRound}</Chip> : null}
      // The events come from the board, the page's one repeating read, so a live page sees the
      // next one revealed, won or cancelled (#4095).
      scheduledEvents={board.events}
      // #246 — an entry's standing is frozen at settlement while each participant's own score
      // stays live, so a late correction can make the two disagree on this very page. Say so
      // rather than let it read as a bug.
      settledNote={displayString('page.contests.boardSettledNote', { when: formatDateTimeDisplay(contest.endsAt, displayPreferences, displayString('page.contests.boardAtEventEnd')) })}
      standings={{ entries: board.entries, isMine, scoreOf: asWritten }}
      summary={countingRule ? <span data-testid="contest-leaderboard-counting-rule">{countingRule}</span> : undefined}
    >
      <ContestEventSwitcher
        events={board.events.filter((event) => event.isRevealed)}
        onChange={read.onShowEvent}
        testId="contest-leaderboard-event-switcher"
        value={board.sportEventId}
      />
      <EntryRows
        contest={contest}
        emptyMessage={displayString('page.contests.boardNoEntries')}
        entries={board.entries}
        isMine={isMine}
        leagueCode={leagueCode}
        onSearch={read.onSearch}
        search={read.search}
        shownEntries={read.shown.data.entries}
        // An event's picks are opened on its first covered slot, as its standings are kept (#2016).
        slot={contest.coveredSlots.find((slot) => slot.sportEventId === board.sportEventId)}
      />
    </LeaderboardFrame>
  );
}

/** What a board shown by week says of its own. */
interface WeeklyWords {
  /** The contest's rules, under its name. */
  summary: ReactNode;
  /** The lines above the rows, given whether a week has started. */
  notes: (isUnderWay: boolean) => ReactNode;
  /** What a row says under the entry's name. */
  noteOf: (entry: ContestEntryStandingSummaryDto) => ReactNode;
  /** A row's total as the winners banner says it. */
  scoreOf: (totalText: string) => string;
  /** What a row's total counts, under it, where the figure alone does not say. */
  totalCaption?: string;
}

/**
 * A contest played by week, or by round in a playoff (#4097): an entry opens on the week shown,
 * the latest under way unless the viewer turns to an earlier one.
 */
function WeeklyBoard<Board extends PickEmLeaderboardResponse | SurvivorLeaderboardResponse>({ action, contest, leagueCode, mySquadId, read, testId, wordsOf }: {
  /** The log action of a board that does not load. */
  action: string;
  contest: ContestDetailDto;
  leagueCode: string;
  mySquadId: string | null;
  read: Pick<BoardReads<LeaderboardKind, Board>, 'shown' | 'whole'> & BoardSearch;
  testId: string;
  wordsOf: (board: Board) => WeeklyWords;
}) {
  // Which week an opened entry shows; null is the server's choice, the latest that has started.
  const [requestedWeekId, setRequestedWeekId] = useState<string | null>(null);
  const fallback = useLeaderboardFallback(bothReads(read.whole, read.shown), { action, contestId: contest.id });
  if (fallback || !read.whole.data || !read.shown.data) {
    return fallback;
  }

  const board = read.whole.data;
  const words = wordsOf(board);
  const isMine = isMineFor(mySquadId);
  const shownWeekId = requestedWeekId ?? board.currentWeekId;
  // The weeks come from the board, the page's one repeating read, so a live page sees the next one start (#4095).
  const startedWeekIds = new Set(board.weeks.filter((week) => week.started).map((week) => week.contestSeasonSlotId));
  const slot = contest.coveredSlots.find((covered) => covered.contestSeasonSlotId === shownWeekId);

  return (
    <LeaderboardFrame
      contest={contest}
      isUnscored={board.standsLevel}
      leagueCode={leagueCode}
      notes={words.notes(startedWeekIds.size > 0)}
      scheduledEvents={board.weeks.map(({ name, status }) => ({ name, status, weekName: null }))}
      standings={{ entries: board.entries, isMine, scoreOf: words.scoreOf }}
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
      <EntryRows
        contest={contest}
        emptyMessage={displayString('page.contests.lbNoWeekSubmitted')}
        entries={board.entries}
        isMine={isMine}
        leagueCode={leagueCode}
        note={words.noteOf}
        onSearch={read.onSearch}
        search={read.search}
        shownEntries={read.shown.data.entries}
        slot={slot}
        totalCaption={words.totalCaption}
      />
    </LeaderboardFrame>
  );
}

/** What a pick'em row says under the entry's name: its picks right so far, and how many are winning while games are played. */
function picksNote({ standing }: ContestEntryStandingSummaryDto): string | null {
  if (standing.kind !== LeaderboardKind.PICK_EM) return null;
  const right = displayString('page.contests.lbPicksRight', { n: standing.correctPickCount });
  return standing.winningInPlayPickCount === null ? right : `${right} · ${displayString('page.contests.lbPicksWinningNow', { n: standing.winningInPlayPickCount })}`;
}

/** A pick'em contest's season (#718): each entry's points, its picks right and how many are winning now. */
function PickEmBoard(props: BoardProps<PickEmRead>) {
  return (
    <WeeklyBoard
      {...props}
      action="pickEmLeaderboard.load.failed"
      testId="pick-em-leaderboard"
      wordsOf={(board) => ({
        summary: <span data-testid="pick-em-leaderboard-mode">{formatPickEmRulesName(board)}</span>,
        notes: (isUnderWay) => (isUnderWay ? null : <p data-testid="pick-em-leaderboard-not-started">{displayString('page.contests.lbPickEmNotStarted')}</p>),
        noteOf: picksNote,
        scoreOf: asWritten,
      })}
    />
  );
}

/** What a survivor row says under the entry's name: whether it is in, and its pick in the week being played once that shows. */
function SurvivorNote({ board, entry: { id, standing } }: { board: SurvivorLeaderboardResponse; entry: ContestEntryStandingSummaryDto }) {
  if (standing.kind !== LeaderboardKind.SURVIVOR) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <OnOffBadge
        detail={survivorStandingDetail(standing, board)}
        on={standing.alive}
        testId={`survivor-leaderboard-standing-${id}`}
        words={{ on: displayString('page.contests.survIn'), off: displayString('page.contests.survOut') }}
      />
      {standing.currentWeekPick === null ? null : (
        <span data-testid={`survivor-leaderboard-pick-${id}`}>{displayString('page.contests.lbSurvivorPicked', { team: survivorPickLabel(standing.currentWeekPick) })}</span>
      )}
    </span>
  );
}

/**
 * A survivor contest (#719, #1757): whether each entry is in ("In · 1 life left", "Out · Week 9")
 * and the weeks it survived. On a playoff bracket (#785) each round is a week.
 */
function SurvivorBoard(props: BoardProps<SurvivorRead>) {
  const { locale } = useDisplayPreferences();
  return (
    <WeeklyBoard
      {...props}
      action="survivorLeaderboard.load.failed"
      testId="survivor-leaderboard"
      wordsOf={(board) => {
        const stillIn = board.entries.filter(({ standing }) => standing.kind === LeaderboardKind.SURVIVOR && standing.alive).length;
        return {
          summary: <span data-testid="survivor-leaderboard-rules">{describeSurvivorRules(board.rules)}</span>,
          notes: (isUnderWay) => (
            <>
              {board.entries.length ? (
                <p data-testid="survivor-leaderboard-still-in">{displayString('page.contests.lbStillIn', { count: stillIn, n: formatNumber(stillIn, locale) })}</p>
              ) : null}
              {isUnderWay ? null : <p data-testid="survivor-leaderboard-not-started">{displayString('page.contests.lbSurvivorNotStarted')}</p>}
            </>
          ),
          noteOf: (entry) => <SurvivorNote board={board} entry={entry} />,
          scoreOf: (totalText) => displayString('page.contests.lbWeeksSurvivedTotal', { total: totalText }),
          totalCaption: displayString('page.contests.lbWeeks'),
        };
      }}
    />
  );
}

/**
 * A bracket contest (#721, #1753): a grid of entries, each opening its whole bracket on the
 * entry's page (#4105) from its name or View bracket in its "⋯", and so does a link naming one
 * (`?entry=`, #1762) once the board shows it.
 */
function BracketBoard({ contest, leagueCode, mySquadId, read }: BoardProps<BracketRead>) {
  const fallback = useLeaderboardFallback(bothReads(read.whole, read.shown), { action: 'bracketLeaderboard.load.failed', contestId: contest.id });
  const linkedEntry = useLinkedEntry();
  const myEntriesFilter = useMyEntriesFilter();
  const peekOf = useEntryPeek({ leagueCode, leagueId: contest.leagueId });
  if (fallback || !read.whole.data || !read.shown.data) {
    return fallback;
  }

  const board = read.whole.data;
  const isMine = isMineFor(mySquadId);
  const entryPath = (entryId: string) => buildLeagueContestEntryPath(leagueCode, contest.id, entryId);
  const shownRows = toBracketRows(read.shown.data.entries);
  const linkedRow = shownRows.find((row) => row.id === linkedEntry.entryId);
  if (linkedRow) {
    return <Navigate replace to={entryPath(linkedRow.id)} />;
  }
  // The viewer's best placed entry: the first of theirs, in the order the API ranked them.
  const myBest = board.entries.find((entry) => isMine(entry) && entry.displayPosition !== null);

  return (
    <LeaderboardFrame
      contest={contest}
      isUnscored={board.standsLevel}
      leagueCode={leagueCode}
      notes={board.finalTotalPoints === null ? null : (
        <p data-testid="bracket-leaderboard-final-total">
          {displayString('page.contests.boardFinalTotal', { points: board.finalTotalPoints, unit: contestScoreUnit(contest.sport) })}
        </p>
      )}
      scheduledEvents={board.events}
      // A cancelled event scored nobody, so there are no winners to name and nothing to freeze; its own notice says so.
      settledNote={board.eventCancelled ? null : undefined}
      standings={board.eventCancelled ? undefined : { entries: board.entries, isMine, scoreOf: asWritten }}
    >
      <SectionCard
        bare
        testId="contest-leaderboard-card"
        title={displayString('page.contests.lbStandings')}
        trailing={myBest ? (
          <Text data-testid="bracket-leaderboard-my-best" variant="meta">
            {displayString('page.contests.lbYourBest', { place: myBest.displayPosition ?? '', entry: myBest.name, points: myBest.totalText ?? '' })}
          </Text>
        ) : undefined}
      >
        <DataGrid
          columns={bracketColumns({ entryPath, isMine, peekOf })}
          data={shownRows}
          emptyMessage={displayString('page.contests.boardNoBrackets')}
          getRowId={(row) => row.id}
          headerTone="scoreboard"
          landOnRowId={linkedEntry.entryId}
          rowActions={({ id, name }) => (
            <RowActionsMenu
              actions={[actionOf.goes({ label: displayString('page.contests.boardViewBracket'), testId: `bracket-leaderboard-open-${id}`, to: entryPath(id) })]}
              label={displayString('page.contests.boardActionsFor', { entry: name })}
              testId={`bracket-leaderboard-actions-${id}`}
            />
          )}
          rowNoun="page.shared.gridRowEntry"
          rowTestId={(row) => `bracket-leaderboard-row-${row.id}`}
          search={{ label: displayString('page.contests.boardFindEntry'), placeholder: displayString('page.contests.boardFindEntry'), testId: 'contest-leaderboard-search' }}
          showColumnFilters={false}
          tableTestId="bracket-leaderboard-table"
          // #1750 — the switch is offered when the whole board holds one of the viewer's entries.
          toolbarEnd={board.entries.some(isMine) ? <MyEntriesToggle checked={myEntriesFilter.isOn} onCheckedChange={myEntriesFilter.setOn} /> : undefined}
          urlKey="board"
        />
      </SectionCard>
    </LeaderboardFrame>
  );
}

/**
 * A contest's ranked board once it is live or final, one for every kind the API names (#4377): a
 * lineup's, a pick'em's, a survivor's or a bracket's. The page hands it the contest and that
 * board's read; it picks the columns and notes by the read's kind and arranges the rows as sent.
 * It ranks nothing: places, totals and who has an entry are the API's. While the read loads or
 * after it fails it says so in the board's place. It opens when the event starts; before then the
 * server refuses it and it says picks are not revealed yet.
 */
export function Leaderboard({ contest, read }: {
  contest: ContestDetailDto;
  /** The board's read, in the kind the contest's `board` names. */
  read: LeaderboardRead;
}) {
  const { leagueCode, viewer: { mySquadId } } = useContestLeague(contest.leagueId);
  const shared = { contest, leagueCode, mySquadId };
  switch (read.kind) {
    case LeaderboardKind.ROSTER:
      return <RosterBoard {...shared} read={read} />;
    case LeaderboardKind.PICK_EM:
      return <PickEmBoard {...shared} read={read} />;
    case LeaderboardKind.SURVIVOR:
      return <SurvivorBoard {...shared} read={read} />;
    case LeaderboardKind.BRACKET:
      return <BracketBoard {...shared} read={read} />;
  }
}
