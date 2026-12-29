import { displayString } from '@poolmaster/contract/display-strings';
import type { ReactNode } from 'react';
import { Chip, DetailsPeek, PeekCard, Text, cn } from '@/features/shared/ui';
import { upperFirst } from '@/lib/upper-first';
import type { LeaderboardPickRow } from './contest-leaderboard';
import type { LeaderboardDetailColumn } from './scoring-family-ui/types';

/**
 * A lineup's picks in columns: the participant's place, name and score, then the columns its event
 * is scored by. The leaderboard lists every entry's picks under one row of heads; an entry opened
 * alone (`EntryStandingBody`) lists its own.
 */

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
 * is the page's colour unless what holds the table sets `--lineup-surface` to its own.
 */
const PINNED_CELL_SURFACE =
  'bg-[var(--lineup-surface,var(--background))] group-hover/pick:[background-image:linear-gradient(var(--table-row-hover-surface),var(--table-row-hover-surface))]';

/**
 * The heads and rows that scroll sideways together when the columns' minimum widths are wider
 * than the screen; the page itself never widens. It is a size container, so `100cqw` inside it is
 * its visible width.
 */
export function LineupColumns({ children, contentTestId, testId }: { children: ReactNode; contentTestId?: string; testId?: string }) {
  return (
    <div className={cn('overflow-x-auto [container-type:inline-size]', POS_WIDTH)} data-testid={testId}>
      <div className="min-w-min" data-testid={contentTestId}>{children}</div>
    </div>
  );
}

/** The heads over the picks: place, what the sport calls a participant, total, then the event's own. */
export function LineupColumnHeads({ columns, participant }: { columns: readonly LeaderboardDetailColumn[]; participant: string }) {
  return (
    <Text
      as="div"
      className="grid gap-2 rounded-lg bg-surface-inverse px-4 py-2"
      data-testid="contest-leaderboard-column-headers"
      style={{ gridTemplateColumns: gridColumns(columns) }}
      tone="primary"
      variant="label"
    >
      <span className={cn(PINNED_POSITION, 'rounded-l-lg bg-surface-inverse')}>{displayString('page.contests.boardPos')}</span>
      <span className={cn(PINNED_NAME, 'bg-surface-inverse')}>{upperFirst(participant)}</span>
      <span className="text-right">{displayString('page.contests.boardTot')}</span>
      {columns.map((column) => (
        <span className="flex flex-col items-end gap-1 text-right" data-testid={column.testId} key={column.key}>
          {column.label}
          {column.isLive ? (
            <Chip className="px-1.5 py-0" data-testid={`${column.testId ?? column.key}-live`} tone="live">{displayString('page.contests.boardLive')}</Chip>
          ) : null}
        </span>
      ))}
    </Text>
  );
}

/**
 * One participant under an entry. Where the family has a stat line (a team's latest result), the
 * entry's Stats switch adds it under the name (#1747), and a cell with a peek opens it in a
 * popover.
 */
export function LineupPickRow({
  columns,
  entryId,
  pick,
  showStats,
}: {
  columns: readonly LeaderboardDetailColumn[];
  entryId: string;
  pick: LeaderboardPickRow;
  showStats: boolean;
}) {
  // #1740 — a pick outside the best N: listed, struck through and in italics, out of the total.
  const droppedLook = { setApart: pick.isDropped, size: 'inherit', tone: pick.isDropped ? 'muted' : 'default' } as const;
  const droppedClass = pick.isDropped ? 'line-through' : undefined;
  const testId = `contest-leaderboard-pick-${entryId}-${pick.pickId}`;
  return (
    <div className="group/pick px-4 py-2 transition hover:bg-row-hover" data-testid={testId}>
      <Text as="div" className="grid items-start gap-2" style={{ gridTemplateColumns: gridColumns(columns) }}>
        <Text className={cn(PINNED_POSITION, PINNED_CELL_SURFACE)} data-testid={`${testId}-position`} size="inherit" tone="muted">{pick.position ?? NO_SCORE}</Text>
        {/* The worst M - N picks: visibly present, visibly excluded from the total. */}
        <Text {...droppedLook} className={cn(PINNED_NAME, PINNED_CELL_SURFACE, 'min-w-0', droppedClass)} data-dropped={pick.isDropped || undefined} data-testid={`${testId}-name`}>
          <span className="block truncate">{pick.participantName}</span>
          {showStats && pick.statLine ? (
            // Inside the name's cell, a dropped pick's line is struck through and italic with it.
            <Text as="span" className="block" data-testid={`${testId}-stats`} size="xs" tone="muted" variant="meta">
              {pick.statLine}
            </Text>
          ) : null}
        </Text>
        <Text {...droppedLook} className={cn('text-right', droppedClass)} weight="medium">
          {pick.total ?? NO_SCORE}
        </Text>
        {pick.detailCells.map((cell) => (
          // #478 — a cell the participant did not play counts at a fixed value; set apart
          // so the total is explainable, and named for a screen reader.
          <Text
            aria-label={cell.unplayed?.ariaLabel}
            className="text-right"
            data-testid={cell.testId}
            data-unplayed={cell.unplayed ? true : undefined}
            setApart={cell.unplayed !== undefined}
            key={cell.key}
            size="inherit"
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
            ) : cell.chip && cell.text ? (
              <Chip className="whitespace-nowrap px-2 py-0.5" tone={cell.chip}>{cell.text}</Chip>
            ) : (cell.text ?? NO_SCORE)}
          </Text>
        ))}
      </Text>
    </div>
  );
}
