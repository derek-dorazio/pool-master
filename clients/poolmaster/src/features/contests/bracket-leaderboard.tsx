import { displayString } from '@poolmaster/contract/display-strings';
import type { ColumnDef } from '@tanstack/react-table';
import { ContestType, PickOutcome } from '@poolmaster/contract';
import { useState } from 'react';
import type { ContestDetailDto } from '@/lib/api';
import { Button, TeamLine } from '@/features/shared/ui';
import { BracketEntryDialog, type BracketBoardRow } from './bracket-entry-dialog';
import { formatPoints } from './bracket-layout';
import { contestScoreUnit } from './contest-sport';
import { settledNote, entryColumn, isMySquadsEntry, placeColumn, totalColumn } from './leaderboard-columns';
import { LeaderboardFrame, ScoreboardGrid, YourBestNote } from './leaderboard-kit';
import { CONTEST_TYPE_ICONS } from './contest-type-icons';
import { bothReads, useLeaderboardFallback } from './use-leaderboard-fallback';
import { useContestLeague } from './use-contest-league';
import { useBracketLeaderboardQuery } from './use-contest-leaderboard';
import { useLandOnEntry, useLinkedEntry } from './use-linked-entry';
import { useMyEntriesFilter } from './use-my-entries-filter';

/** The prefix of the board's test ids. */
const TEST_ID = 'bracket-leaderboard';

const BracketIcon = CONTEST_TYPE_ICONS[ContestType.BRACKET];

/** A plain figure column: right picks, most possible. */
function figureColumn(id: string, header: string, value: (row: BracketBoardRow) => number): ColumnDef<BracketBoardRow> {
  return {
    id,
    header,
    accessorFn: value,
    cell: ({ row }) => <span data-testid={`${TEST_ID}-${id}-${row.original.entryId}`}>{value(row.original)}</span>,
  };
}

/**
 * The bracket board's columns (#1753): the entry, with the bracket icon that opens its bracket
 * and pinned while the rest scroll sideways on a phone; its champion, struck through once out;
 * points, right picks and the most it can still reach.
 */
function bracketColumns({
  contestId,
  leagueCode,
  leagueId,
  mySquadId,
  onOpen,
}: {
  contestId: string;
  leagueCode: string;
  leagueId: string;
  mySquadId: string | null;
  onOpen: (row: BracketBoardRow) => void;
}): ColumnDef<BracketBoardRow>[] {
  const entry = entryColumn<BracketBoardRow>(TEST_ID, {
    contestId,
    isMine: isMySquadsEntry(mySquadId),
    leading: (row) => (
      <Button
        aria-label={displayString('page.contests.boardViewBracketFor', { entry: row.entryName })}
        placement={{ inLine: "md" }}
        data-testid={`${TEST_ID}-open-${row.entryId}`}
        onClick={() => onOpen(row)}
        size="xs"
        title={displayString('page.contests.boardViewBracket')}
        type="button"
        variant="icon"
      >
        <BracketIcon aria-hidden size={16} />
      </Button>
    ),
    leagueCode,
    leagueId,
    truncateName: true,
  });
  return [
    placeColumn(TEST_ID),
    {
      ...entry,
      // Wide enough to keep the icon, the name and its (i) on a line while the rest scroll under it.
      cell: (context) => <span className="block w-56">{typeof entry.cell === 'function' ? entry.cell(context) : null}</span>,
      meta: { pinned: 'start' },
    },
    {
      id: 'champion',
      header: displayString('page.contests.boardChampion'),
      accessorFn: (row) => row.champion?.name ?? '',
      cell: ({ row }) => {
        const { champion, entryId } = row.original;
        return champion ? (
          <span className="block w-36">
            <TeamLine
              mark={champion.outcome === PickOutcome.BUSTED ? 'wrong' : 'none'}
              name={champion.name}
              seed={champion.seedNumber}
              testId={`${TEST_ID}-champion-${entryId}`}
            />
          </span>
        ) : <span data-testid={`${TEST_ID}-champion-${entryId}`}>—</span>;
      },
    },
    totalColumn(TEST_ID, { header: displayString('page.contests.boardPts'), id: 'points', value: (row) => row.points }),
    figureColumn('right', displayString('page.contests.boardRight'), (row) => row.correctPickCount),
    figureColumn('max', displayString('page.contests.boardMax'), (row) => row.maxPossiblePoints),
  ];
}

/**
 * A bracket contest's leaderboard (#721, #1753): place, the entry, its champion, points, right
 * picks and the most it can still reach. Each entry's bracket icon opens its whole bracket in a
 * dialog; the tiebreaker is there too, and a link naming an entry (`?entry=`) opens it there. It opens when the event starts, like every contest board;
 * before then the server refuses it and the page says picks are not revealed yet. Polled while
 * the contest is live, so places move with the results; once the contest settles the same read
 * serves the frozen standings.
 */
export function BracketLeaderboard({ contest }: { contest: ContestDetailDto }) {
  const contestId = contest.id;
  const myEntriesFilter = useMyEntriesFilter();
  // The whole board heads the page; the rows are the API's answer to My entries (#3173).
  const leaderboardQuery = useBracketLeaderboardQuery(contestId, contest.status);
  const shownQuery = useBracketLeaderboardQuery(contestId, contest.status, { mine: myEntriesFilter.isOn });
  const { leagueCode, viewer } = useContestLeague(contest.leagueId);
  const fallback = useLeaderboardFallback(bothReads(leaderboardQuery, shownQuery), { action: 'bracketLeaderboard.load.failed', contestId });
  const [openEntryId, setOpenEntryId] = useState<string | null>(null);
  const linkedEntry = useLinkedEntry();
  const landOn = useLandOnEntry();

  if (fallback || !leaderboardQuery.data || !shownQuery.data) {
    return fallback;
  }

  const board = leaderboardQuery.data;
  const mySquadId = viewer.mySquadId;
  // The row is read from the board each poll, so the dialog's line moves with the results.
  const openRow = board.entries.find((entry) => entry.entryId === openEntryId) ?? null;
  // #1762 — an entry a link names opens in the dialog, once, when the board shows it.
  const shownEntries = shownQuery.data.entries;
  const linkedRow = shownEntries.find((entry) => entry.entryId === linkedEntry.entryId);
  landOn(linkedRow?.entryId ?? null, () => setOpenEntryId(linkedRow?.entryId ?? null));

  return (
    <LeaderboardFrame
      contest={contest}
      isUnscored={board.entries.length > 0 && board.entries.every((entry) => entry.points === 0 && entry.correctPickCount === 0)}
      // A cancelled event scored nobody, so there are no winners to name.
      finalRows={board.eventCancelled ? undefined : board.entries.map((entry) => ({
        entryName: entry.entryName,
        isMine: isMySquadsEntry(mySquadId)(entry),
        position: entry.position,
        score: formatPoints(entry.points),
      }))}
      leagueCode={leagueCode}
      notes={(
        <>
          {board.finalTotalPoints !== null ? (
            <p data-testid="bracket-leaderboard-final-total">
              {displayString('page.contests.boardFinalTotal', { points: board.finalTotalPoints, unit: contestScoreUnit(contest.sport) })}
            </p>
          ) : null}
          {/* A cancelled event is the contest page's shared schedule notice (#1768). */}
        </>
      )}
      // A cancelled event's note stands in for the settled one: nothing was scored to freeze.
      settledNote={board.eventCancelled ? null : settledNote()}
    >
      <ScoreboardGrid
        trailing={<YourBestNote entries={board.entries} mySquadId={mySquadId} points={(entry) => entry.points} testId="bracket-leaderboard-my-best" />}
        columns={bracketColumns({ contestId, leagueCode, leagueId: contest.leagueId, mySquadId, onOpen: (row) => setOpenEntryId(row.entryId) })}
        data={shownEntries}
        hasMine={board.entries.some(isMySquadsEntry(mySquadId))}
        emptyMessage={displayString('page.contests.boardNoBrackets')}
        rowTestIdPrefix="bracket-leaderboard-row"
        tableTestId="bracket-leaderboard-table"
      />
      <BracketEntryDialog
        contest={contest}
        isMine={openRow !== null && isMySquadsEntry(mySquadId)(openRow)}
        onClose={() => {
          setOpenEntryId(null);
          linkedEntry.clear();
        }}
        row={openRow}
        sportEventId={board.sportEventId}
      />
    </LeaderboardFrame>
  );
}
