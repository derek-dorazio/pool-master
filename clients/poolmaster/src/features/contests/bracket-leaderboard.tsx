import { displayString } from '@poolmaster/contract/display-strings';
import type { ColumnDef } from '@tanstack/react-table';
import { ContestType, LeaderboardKind, PickOutcome } from '@poolmaster/contract';
import { Navigate } from 'react-router';
import type { ContestDetailDto, ContestEntryStandingSummaryDto } from '@/lib/api';
import { buildLeagueContestEntryPath } from '@/features/leagues/league-routing';
import { LinkButton, TeamLine } from '@/features/shared/ui';
import { contestScoreUnit } from './contest-sport';
import { settledNote, entryColumn, isMySquadsEntry, placeColumn, toBoardRow, totalColumn } from './leaderboard-columns';
import { LeaderboardFrame, ScoreboardGrid, YourBestNote } from './leaderboard-kit';
import { CONTEST_TYPE_ICONS } from './contest-type-icons';
import { bothReads, useLeaderboardFallback } from './use-leaderboard-fallback';
import { useContestLeague } from './use-contest-league';
import { useBracketLeaderboardQuery } from './use-contest-leaderboard';
import { useLinkedEntry } from './use-linked-entry';
import { useMyEntriesFilter } from './use-my-entries-filter';

type BracketBoardRow = ReturnType<typeof toBracketRows>[number];

/** The prefix of the board's test ids. */
const TEST_ID = 'bracket-leaderboard';

const BracketIcon = CONTEST_TYPE_ICONS[ContestType.BRACKET];

const NOTHING_YET = '—';

/** The board's rows, each with what a bracket's shows beside its total: the API answers a bracket contest's rows with the bracket arm alone. */
function toBracketRows(entries: readonly ContestEntryStandingSummaryDto[]) {
  return entries.flatMap((entry) => (entry.standing.kind === LeaderboardKind.BRACKET
    ? [{ ...toBoardRow(entry), champion: entry.standing.champion, maxPossiblePoints: entry.standing.maxPossiblePoints, points: entry.totalText ?? '' }]
    : []));
}

/**
 * The bracket board's columns (#1753): the entry, with the bracket icon that opens its bracket's page
 * and pinned while the rest scroll sideways on a phone; its champion, struck through once out;
 * points and the most it can still reach.
 */
function bracketColumns({
  contestId,
  leagueCode,
  leagueId,
  mySquadId,
}: {
  contestId: string;
  leagueCode: string;
  leagueId: string;
  mySquadId: string | null;
}): ColumnDef<BracketBoardRow>[] {
  const entry = entryColumn<BracketBoardRow>(TEST_ID, {
    contestId,
    isMine: isMySquadsEntry(mySquadId),
    leading: (row) => (
      <LinkButton
        aria-label={displayString('page.contests.boardViewBracketFor', { entry: row.entryName })}
        placement={{ inLine: "md" }}
        data-testid={`${TEST_ID}-open-${row.entryId}`}
        size="xs"
        title={displayString('page.contests.boardViewBracket')}
        to={buildLeagueContestEntryPath(leagueCode, contestId, row.entryId)}
        variant="icon"
      >
        <BracketIcon aria-hidden size={16} />
      </LinkButton>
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
      accessorFn: (row) => row.champion?.name,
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
        ) : <span data-testid={`${TEST_ID}-champion-${entryId}`}>{NOTHING_YET}</span>;
      },
    },
    totalColumn<BracketBoardRow, string>(TEST_ID, { header: displayString('page.contests.boardPts'), id: 'points', value: (row) => row.points }),
    {
      id: 'max',
      header: displayString('page.contests.boardMax'),
      accessorFn: (row) => row.maxPossiblePoints,
      cell: ({ row }) => <span data-testid={`${TEST_ID}-max-${row.original.entryId}`}>{row.original.maxPossiblePoints}</span>,
    },
  ];
}

/**
 * A bracket contest's leaderboard (#721, #1753): place, the entry, its champion, points
 * and the most it can still reach. Each entry's bracket icon opens its whole bracket on
 * the entry's page (#4105), the tiebreaker with it, and a link naming an entry (`?entry=`) goes on
 * to that page. It opens when the event starts, like every contest board;
 * before then the server refuses it and the page says picks are not revealed yet. Read again when
 * the API says to while the contest is live, so places move with the results; once the contest
 * settles the same read serves the frozen standings.
 */
export function BracketLeaderboard({ contest }: { contest: ContestDetailDto }) {
  const contestId = contest.id;
  const myEntriesFilter = useMyEntriesFilter();
  // The whole board heads the page; the rows are the API's answer to My entries (#3173).
  const leaderboardQuery = useBracketLeaderboardQuery(contestId);
  const shownQuery = useBracketLeaderboardQuery(contestId, { mine: myEntriesFilter.isOn });
  const { leagueCode, viewer } = useContestLeague(contest.leagueId);
  const fallback = useLeaderboardFallback(bothReads(leaderboardQuery, shownQuery), { action: 'bracketLeaderboard.load.failed', contestId });
  const linkedEntry = useLinkedEntry();

  if (fallback || !leaderboardQuery.data || !shownQuery.data) {
    return fallback;
  }

  const board = leaderboardQuery.data;
  const entries = toBracketRows(board.entries);
  const mySquadId = viewer.mySquadId;
  // #1762: an entry a link names opens on its page, once the board shows it.
  const shownEntries = toBracketRows(shownQuery.data.entries);
  const linkedRow = shownEntries.find((entry) => entry.entryId === linkedEntry.entryId);
  if (linkedRow) {
    return <Navigate replace to={buildLeagueContestEntryPath(leagueCode, contestId, linkedRow.entryId)} />;
  }

  return (
    <LeaderboardFrame
      contest={contest}
      isUnscored={board.standsLevel}
      // A cancelled event scored nobody, so there are no winners to name.
      finalRows={board.eventCancelled ? undefined : entries.map((entry) => ({
        entryName: entry.entryName,
        isMine: isMySquadsEntry(mySquadId)(entry),
        position: entry.position,
        score: entry.points,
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
      scheduledEvents={board.events}
      // A cancelled event's note stands in for the settled one: nothing was scored to freeze.
      settledNote={board.eventCancelled ? null : settledNote()}
    >
      <ScoreboardGrid
        trailing={<YourBestNote entries={entries} mySquadId={mySquadId} testId="bracket-leaderboard-my-best" total={(entry) => entry.points} />}
        columns={bracketColumns({ contestId, leagueCode, leagueId: contest.leagueId, mySquadId })}
        data={shownEntries}
        hasMine={entries.some(isMySquadsEntry(mySquadId))}
        emptyMessage={displayString('page.contests.boardNoBrackets')}
        rowTestIdPrefix="bracket-leaderboard-row"
        tableTestId="bracket-leaderboard-table"
      />
    </LeaderboardFrame>
  );
}
