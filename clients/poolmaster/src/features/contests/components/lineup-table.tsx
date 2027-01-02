import { displayString } from '@poolmaster/contract/display-strings';
import type { ReactNode } from 'react';
import { formatDollars, type Sport } from '@poolmaster/contract';
import { DetailsPeek, EnumBadge, PeekCard, Text, formatDateTimeDisplay, useDisplayPreferences } from '@/features/shared/ui';
import { upperFirst } from '@/lib/upper-first';
import { useEventRoundNames } from '../use-bracket-round-label';
import { buildEntryLineupView, type EntryLineup } from './scoring-families/entry-lineup';
import type { LeaderboardDetailColumn, LeaderboardPickRow } from './scoring-families/types';

/** An unscored cell. A participant with nothing posted is not a zero. */
const NO_SCORE = '—';

/**
 * Position, name and total take fixed tracks (the name takes the slack); the family's columns
 * follow. Every track keeps a real minimum, the name's too: where the row is narrower than the
 * minimums (a phone, a bracket of six rounds), the board scrolls sideways instead of
 * squeezing the name to nothing.
 */
function gridColumns(columns: readonly LeaderboardDetailColumn[]) {
  return [
    // Pos's minimum is the board's --pos-width, which the pinned name column also reads.
    'minmax(var(--pos-width),0.3fr)',
    'minmax(6rem,1.5fr)',
    'minmax(48px,0.4fr)',
    ...columns.map((column) => column.width),
  ].join(' ');
}

/* On a phone the columns scroll sideways (#1627), so two of them stay put while the rest move. */
/** The Pos column: pinned to the left, its background reaching back over the row's padding. */
const PINNED_POSITION = 'sticky left-0 z-[1] -ml-4 pl-4';
/** The name column: pinned just right of Pos (the row's 16px padding, Pos's width, an 8px gap). */
const PINNED_NAME = 'sticky left-[calc(var(--pos-width)+24px)] z-[1] -mr-2 pr-2';
/** Pos's width while the board scrolls, set once on the board for its grid and the pinned name. */
const POS_WIDTH = '[--pos-width:36px]';
/**
 * A pinned cell is opaque so the columns slide under it, and takes the row's hover tint on top. It
 * is filled as the surface the table is on says it is (`--surface-fill`).
 */
const PINNED_CELL_SURFACE =
  'bg-[var(--surface-fill)] group-hover/pick:[background-image:linear-gradient(var(--table-row-hover-surface),var(--table-row-hover-surface))]';

/**
 * The heads and rows that scroll sideways together when the columns' minimum widths are wider
 * than the screen; the page itself never widens. It is a size container, so `100cqw` inside it is
 * its visible width.
 */
function LineupColumns({ children }: { children: ReactNode }) {
  return (
    <div className="focus-ring-over">
      <div className={`overflow-x-auto [container-type:inline-size] ${POS_WIDTH}`} data-testid="entry-standing-lineup">
        <div className="min-w-min">{children}</div>
      </div>
    </div>
  );
}

/** The heads over the picks: place, what the sport calls a participant, total, then the event's own. */
function LineupColumnHeads({ columns, participant }: { columns: readonly LeaderboardDetailColumn[]; participant: string }) {
  return (
    <div
      className="grid gap-2 rounded-lg bg-surface-inverse px-4 py-2"
      data-surface="inverse"
      data-testid="contest-leaderboard-column-headers"
      style={{ gridTemplateColumns: gridColumns(columns) }}
    >
      <div className={`${PINNED_POSITION} rounded-l-lg bg-surface-inverse`}><Text as="div" tone="accent" variant="label">{displayString('page.contests.boardPos')}</Text></div>
      <div className={`${PINNED_NAME} bg-surface-inverse`}><Text as="div" tone="accent" variant="label">{upperFirst(participant)}</Text></div>
      <Text align="right" tone="accent" variant="label">{displayString('page.contests.boardTot')}</Text>
      {columns.map((column) => (
        <Text align="right" data-testid={column.testId} key={column.key} tone="accent" variant="label">{column.label}</Text>
      ))}
    </div>
  );
}

/**
 * One participant under an entry. A family's stat line (a team's latest result) is under the name
 * (#1747), and a cell with a peek opens it in a popover.
 */
function LineupPickRow({
  columns,
  entryId,
  pick,
}: {
  columns: readonly LeaderboardDetailColumn[];
  entryId: string;
  pick: LeaderboardPickRow;
}) {
  // #1740 — a pick outside the best N: listed, struck through and in italics, out of the total.
  const droppedLook = { setApart: pick.isDropped, tone: pick.isDropped ? 'muted' : 'default' } as const;
  const droppedClass = pick.isDropped ? 'line-through decoration-muted-foreground' : '';
  const testId = `contest-leaderboard-pick-${entryId}-${pick.pickId}`;
  return (
    <div className="group/pick px-4 py-2 transition hover:bg-row-hover" data-testid={testId}>
      <div className="grid items-start gap-2" style={{ gridTemplateColumns: gridColumns(columns) }}>
        <div className={`${PINNED_POSITION} ${PINNED_CELL_SURFACE}`} data-testid={`${testId}-position`}><Text as="div" tone="muted">{pick.position ?? NO_SCORE}</Text></div>
        {/* The worst M - N picks: visibly present, visibly excluded from the total. */}
        <div className={`${PINNED_NAME} ${PINNED_CELL_SURFACE} min-w-0 ${droppedClass}`} data-dropped={pick.isDropped || undefined} data-testid={`${testId}-name`}>
          <Text {...droppedLook} as="div" truncate>{pick.participantName}</Text>
          {pick.statLine ? (
            // Inside the name's cell, a dropped pick's line is struck through and italic with it.
            <Text as="div" data-testid={`${testId}-stats`} setApart={pick.isDropped} size="xs" variant="meta">
              {pick.statLine}
            </Text>
          ) : null}
        </div>
        <div className={droppedClass}>
          <Text {...droppedLook} align="right" as="div" weight="medium">{pick.total ?? NO_SCORE}</Text>
        </div>
        {pick.detailCells.map((cell) => (
          // #478 — a cell the participant did not play counts at a fixed value; set apart
          // so the total is explainable, and named for a screen reader.
          <Text
            aria-label={cell.unplayed?.ariaLabel}
            align="right"
            data-testid={cell.testId}
            data-unplayed={cell.unplayed ? true : undefined}
            setApart={cell.unplayed !== undefined}
            key={cell.key}
            tone="muted"
          >
            {cell.peek ? (
              <DetailsPeek
                icon={cell.text ?? NO_SCORE}
                label={displayString('page.contests.boardPeekStats', { name: cell.peek.title })}
                testId={`${cell.testId}-peek`}
                trigger="text"
              >
                <PeekCard facts={cell.peek.facts} title={cell.peek.title} />
              </DetailsPeek>
            ) : cell.standing ? (
              <EnumBadge detail={cell.standing.detail} enum="KnockoutStanding" sport={cell.standing.sport} value={cell.standing.value} />
            ) : (cell.text ?? NO_SCORE)}
          </Text>
        ))}
      </div>
    </div>
  );
}

/** A muted line under the picks. */
function LineupNote({ children, testId }: { children: string; testId: string }) {
  return <div className="px-4 py-2"><Text as="p" data-testid={testId} size="xs" variant="meta">{children}</Text></div>;
}

/**
 * One entry's lineup in one event, as the API scored it: each pick's place, name and score, then
 * the columns of the scoring family its picks carry (golf's rounds, a race's finish, a team's wins,
 * a composite's games), with the notes that explain them. The rows are drawn in the order sent.
 */
export function LineupTable({ entryId, eventId, lineup, participant, sport }: {
  entryId: string;
  /** The event the lineup is shown in, whose rounds a team's games are told by. */
  eventId: string;
  lineup: EntryLineup;
  /** What the contest calls one it picks, over the names: "golfer", "team", "player". */
  participant: string;
  sport: Sport;
}) {
  const displayPreferences = useDisplayPreferences();
  // Only a lineup of teams names a round, so no other reads them.
  const rounds = useEventRoundNames(lineup.picks.some((pick) => pick.knockout !== null) ? eventId : '');
  // The rounds are named before a team's games show, so none reads "Round N" first (#2200).
  if (rounds.isLoading) {
    return null;
  }
  const view = buildEntryLineupView(entryId, lineup, sport, {
    roundName: rounds.nameOfRound,
    formatStart: (startsAt) => formatDateTimeDisplay(startsAt, displayPreferences),
  });
  const { spend } = lineup;
  return (
    <>
      <LineupColumns>
        <LineupColumnHeads columns={view.columns} participant={participant} />
        <div className="divide-y divide-border">
          {view.rows.map((pick) => <LineupPickRow columns={view.columns} entryId={entryId} key={pick.pickId} pick={pick} />)}
        </div>
      </LineupColumns>
      {spend === null ? null : (
        <LineupNote testId="entry-standing-spend">
          {spend.salaryCap === null
            ? displayString('page.contests.budgetSpent', { spent: formatDollars(spend.spent) })
            : displayString('page.contests.budgetSpentOfCap', { spent: formatDollars(spend.spent), cap: formatDollars(spend.salaryCap) })}
        </LineupNote>
      )}
      {view.footnote ? <LineupNote testId={view.footnote.testId}>{view.footnote.text}</LineupNote> : null}
      {view.rows.some((pick) => pick.isDropped) ? (
        <LineupNote testId="contest-leaderboard-dropped-note">{displayString('page.contests.leaderboardDroppedNote')}</LineupNote>
      ) : null}
    </>
  );
}
