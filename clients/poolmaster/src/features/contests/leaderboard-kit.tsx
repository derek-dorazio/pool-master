import { displayString } from '@poolmaster/contract/display-strings';
import type { ColumnDef } from '@tanstack/react-table';
import type { ReactNode } from 'react';
import { ContestFormat, ContestStatus, PodiumPlace } from '@poolmaster/contract';
import type { ContestDetailDto } from '@/lib/api';
import { Chip, DataGrid, DetailsPeek, EnumBadge, PeekCard, SectionCard, Text, WinnersBanner, formatDateTimeDisplay, useDisplayPreferences, type DataGridDetailRow, type WinnersRow } from '@/features/shared/ui';
import { ContestPageFrame } from './contest-header';
import type { ScheduledEvent } from './schedule-changes';
import { contestSchedule } from './use-contest-schedule';
import { settledNote as defaultSettledNote, type BoardRow } from './leaderboard-columns';
import { MyEntriesToggle } from './my-entries-toggle';
import { useLinkedEntry } from './use-linked-entry';
import { useMyEntriesFilter } from './use-my-entries-filter';

/**
 * The pieces every contest leaderboard is built from (#1277): the frame with its notes and the
 * scoreboard grid, with the Place, Entry and total columns in `leaderboard-columns`. A scoring family's board defines only its
 * own columns and notes.
 */

/**
 * The one frame every leaderboard format's standings sit in (#1578): a section titled
 * Standings, with the viewer's best place in its title
 * bar. It is bare, a title and rule with no box, because the board is the page's long content:
 * a box's padding would cost a phone's board 32px of its width.
 */
export function LeaderboardSection({ children, trailing }: { children: ReactNode; trailing?: ReactNode }) {
  return (
    <SectionCard bare testId="contest-leaderboard-card" title={displayString('page.contests.lbStandings')} trailing={trailing}>
      {children}
    </SectionCard>
  );
}

/**
 * A board's standings: the scoreboard grid in the Leaderboard section, searchable by entry, a
 * page at a time, with the "My entries" switch (#1750) while the viewer has an entry on it. With
 * the switch on, the rows are the ones the API answered for it (#3173): the viewer's alone, each
 * still at its real place. An entry a link
 * names (`?entry=`, #1762) is turned to, highlighted and scrolled into view when the board shows it.
 */
export function ScoreboardGrid<Row extends BoardRow>({
  columns,
  data,
  detailRows,
  emptyMessage,
  hasMine,
  rowActions,
  rowTestIdPrefix,
  tableTestId,
  toolbarActions,
  trailing,
}: {
  columns: ColumnDef<Row>[];
  /** The rows the API answered: the viewer's alone while My entries is on (#3173), each at its real place. */
  data: Row[];
  /** The rows under each opened entry, such as its games (`DataGrid`'s `detailRows`). */
  detailRows?: (row: Row) => readonly DataGridDetailRow[];
  emptyMessage: string;
  /** Whether the whole board holds one of the viewer's entries, so the switch is offered. */
  hasMine: boolean;
  /** A row's quick actions (`DataGrid`'s `rowActions`). */
  rowActions?: (row: Row) => ReactNode;
  rowTestIdPrefix: string;
  tableTestId: string;
  /** The board's own buttons at the toolbar's end, after the "My entries" switch, such as "Show all details". */
  toolbarActions?: ReactNode;
  /** The title bar's trailing slot: the viewer's best place (`YourBestNote`). */
  trailing?: ReactNode;
}) {
  const myEntriesFilter = useMyEntriesFilter();
  const linkedEntry = useLinkedEntry();
  return (
    <LeaderboardSection trailing={trailing}>
      <DataGrid
        urlKey="board"
        headerTone="scoreboard"
        columns={columns}
        data={data}
        emptyMessage={emptyMessage}
        rowActions={rowActions}
        rowNoun="page.shared.gridRowEntry"
        getRowId={(row) => row.entryId}
        landOnRowId={linkedEntry.entryId}
        rowTestId={(row) => `${rowTestIdPrefix}-${row.entryId}`}
        search={{ label: displayString('page.contests.boardFindEntry'), placeholder: displayString('page.contests.boardFindEntry'), testId: 'contest-leaderboard-search' }}
        showColumnFilters={false}
        // Flipping the filter starts the board again from its first page, as the lineup board does.
        tableTestId={tableTestId}
        detailRows={detailRows}
        toolbarEnd={hasMine || toolbarActions ? (
          <span className="flex flex-wrap items-center gap-3">
            {hasMine ? <MyEntriesToggle checked={myEntriesFilter.isOn} onCheckedChange={myEntriesFilter.setOn} /> : null}
            {toolbarActions}
          </span>
        ) : undefined}
      />
    </LeaderboardSection>
  );
}

/** One entry of a final board, for the winners banner. */
type FinalRow = {
  entryId: string;
  entryName: string;
  isMine: boolean;
  /** The entry's place; null for an entry the board never placed. */
  position: number | null;
  /** Its score as the board words it, such as "11 pts". */
  score: string;
};

/** Reads a board's finishing place as the podium place, until the board's rows state it (#4386). */
const PODIUM_PLACES: Readonly<Record<number, PodiumPlace>> = { 1: PodiumPlace.FIRST, 2: PodiumPlace.SECOND, 3: PodiumPlace.THIRD };

function toWinnersRow({ entryId, entryName, position, score }: FinalRow): WinnersRow {
  return { id: entryId, name: entryName, podiumPlace: position === null ? null : PODIUM_PLACES[position] ?? null, score: { kind: 'text', text: score } };
}

/**
 * A contest's page once it is live or final (#1739): the contest's frame, the board's own notes
 * under the title, and the board underneath. Once the contest is final its settled note sits in an
 * (i) beside the Final chip, and a board that names its standings (`finalRows`) opens on the
 * winners banner (#1768).
 */
export function LeaderboardFrame({
  children,
  contest,
  finalRows,
  isUnscored = false,
  leagueCode,
  notes,
  scheduledEvents,
  settledNote = defaultSettledNote(),
  summary,
}: {
  children: ReactNode;
  contest: ContestDetailDto;
  /** Every entry on the board, best first, for the winners banner; squares, with a winner per quarter, has none. */
  finalRows?: readonly FinalRow[];
  /** Whether nothing has been scored yet: the board lists every entry level at 0. */
  isUnscored?: boolean;
  leagueCode: string;
  /** The board's own lines under the title, such as the viewer's best place. */
  notes?: ReactNode;
  /** The contest's events as the board answers them, for the cancelled notice; the contest's own where the board lists none. */
  scheduledEvents?: readonly ScheduledEvent[];
  /** The settled words: `defaultSettledNote()` unless the board has words of its own, or null where a note of its own stands instead. */
  settledNote?: ReactNode;
  summary?: ReactNode;
}) {
  const displayPreferences = useDisplayPreferences();
  const isFinal = contest.status === ContestStatus.COMPLETED;
  // #1768 — live before the first score, the board says when scoring starts rather than look broken.
  const firstStart = contest.status === ContestStatus.ACTIVE && isUnscored ? contestSchedule(contest)?.startsAt : undefined;
  const firstStartChip = firstStart ? (
    <Chip data-testid="contest-leaderboard-first-start" tone="info">
      {contest.contestFormat === ContestFormat.PREDICTION
        ? displayString('page.contests.lbFirstGame', { when: formatDateTimeDisplay(firstStart, displayPreferences) })
        : displayString('page.contests.lbScoringStarts', { when: formatDateTimeDisplay(firstStart, displayPreferences) })}
    </Chip>
  ) : null;
  return (
    <ContestPageFrame
      contest={contest}
      headerTestId="contest-leaderboard-header"
      leagueCode={leagueCode}
      notes={firstStartChip || notes ? <>{firstStartChip}{notes}</> : undefined}
      scheduledEvents={scheduledEvents}
      status={isFinal && settledNote ? (
        <span className="inline-flex items-center gap-1">
          <EnumBadge enum="ContestStatus" value={contest.status} />
          <DetailsPeek label={displayString('page.contests.lbAboutFinal')} testId="contest-leaderboard-settled-note">
            <PeekCard subtitle={settledNote} facts={[]} testId="contest-leaderboard-settled-note-card" title={displayString('page.contests.lbFinalResult')} />
          </DetailsPeek>
        </span>
      ) : undefined}
      summary={summary}
      testId="contest-leaderboard"
    >
      {isFinal && finalRows ? (
        <WinnersBanner
          kind="contest"
          rows={finalRows.map(toWinnersRow)}
          testId="contest-winners"
          yourFinish={{ rows: finalRows.filter((row) => row.isMine).map((row) => ({ id: row.entryId, position: row.position })), entryCount: finalRows.length }}
        />
      ) : null}
      {children}
    </ContestPageFrame>
  );
}

/**
 * The viewer's best placed entry, for the Standings title bar: the first of their squad's placed rows, since
 * the server ranks best first. Nothing when the viewer has no placed entry on the board.
 */
export function YourBestNote<Row extends BoardRow>({
  entries,
  mySquadId,
  total,
  testId,
}: {
  entries: Row[];
  mySquadId: string | null;
  /** The entry's total as the board shows it. */
  total: (row: Row) => string;
  testId: string;
}) {
  const myBest = mySquadId === null
    ? undefined
    : entries.find((entry) => entry.squadId === mySquadId && entry.displayPosition !== null);
  if (!myBest) {
    return null;
  }
  return <Text data-testid={testId} variant="meta">{displayString('page.contests.lbYourBest', { place: myBest.displayPosition ?? '', entry: myBest.entryName, points: total(myBest) })}</Text>;
}
