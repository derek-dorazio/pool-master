import type { ReactNode } from "react";
import type { WriteRequest } from "@/lib/api-writes";
import { cn } from "./class-names";
import { DetailsPeekFrame, PeekCard, type PeekFact } from "./details-peek";
import { CellPickChoice, type PickAction } from "./pick-choice";
import { CellFrame, HeaderCellFrame, TableBody, TableFrame, TableHead } from "./simple-table";

/** A row or a column of a board: the number beside it, and whether it is the one being played now. */
export type BoardLine = {
  /** What stands beside it, such as its drawn digit, or "?" before the draw. */
  value: string;
  isLive: boolean;
  testId: string;
};

/**
 * A game board drawn as a square grid of small cells, such as the 10x10 squares board (#1758): a
 * navy band naming the team across the top and one down the side, the number beside each row and
 * column, and equal cells that fill the width it is given, so the whole board fits a phone. Each
 * cell is a `BoardCell`.
 *
 * Use it for: a contest's board, where every cell must show at once.
 *
 * Do not use it for: a table of records, rows that are things with names and figures
 * (`SimpleTable`, `DataGrid`).
 *
 * - Props that matter: `Board` takes its two bands, its `rows` and `columns` (the number at the
 *   head of each, and whether it is live) and `renderCell`. `BoardCell` takes its `state` (the
 *   viewer's own, or a linked entry's, are shaded blue, winners gold, the live one outlined
 *   green), `code`, a corner `tag` such as "Q1" or "Now", and the `name` a screen reader says.
 *   Give it `pick` when a press saves (a `PickChoice` in a `PickChoiceSet`), `peek` when a press
 *   opens its holder, or neither when it is only looked at.
 */
export function Board({ caption, columns, renderCell, rows, sideBand, topBand }: {
  /** What the board is, for a screen reader: "Chiefs rows, Eagles columns". */
  caption: string;
  columns: readonly BoardLine[];
  /** The `BoardCell` at a place, counted from 0 at the top left. */
  renderCell: (rowIndex: number, columnIndex: number) => ReactNode;
  rows: readonly BoardLine[];
  sideBand: BoardBandProps;
  topBand: BoardBandProps;
}) {
  return (
    <TableFrame className="table-fixed border-separate border-spacing-0.5" density="compact" isBoard>
      <caption className="sr-only">{caption}</caption>
      <colgroup>
        <col className="w-5" />
        <col className="w-5 sm:w-7" />
        {columns.map((column) => <col key={column.testId} />)}
      </colgroup>
      <TableHead tone="plain">
        <tr>
          <td aria-hidden colSpan={2} />
          <HeaderCellFrame className="p-0" colSpan={columns.length} scope="colgroup">
            <BoardBand {...topBand} side="top" />
          </HeaderCellFrame>
        </tr>
        <tr>
          <td aria-hidden colSpan={2} />
          {columns.map((column) => <BoardAxisLabel key={column.testId} line={column} scope="col" />)}
        </tr>
      </TableHead>
      <TableBody>
        {rows.map((row, rowIndex) => (
          <tr key={row.testId}>
            {rowIndex === 0 ? (
              <HeaderCellFrame className="relative p-0" rowSpan={rows.length} scope="rowgroup">
                <BoardBand {...sideBand} side="left" />
              </HeaderCellFrame>
            ) : null}
            <BoardAxisLabel line={row} scope="row" />
            {columns.map((column, columnIndex) => (
              <CellFrame className="p-0" key={column.testId}>{renderCell(rowIndex, columnIndex)}</CellFrame>
            ))}
          </tr>
        ))}
      </TableBody>
    </TableFrame>
  );
}

type BoardBandProps = { name: string; testId: string };

/** A navy band naming a team: across the top of the board, or down its side. */
function BoardBand({ name, side, testId }: BoardBandProps & { side: "top" | "left" }) {
  return (
    <div
      className={cn(
        "flex items-center justify-center truncate rounded-sm bg-surface-inverse px-1 text-xs font-bold uppercase tracking-label text-on-inverse",
        // Down the side it fills its cell, which spans the rows, without setting their height:
        // the cell is `relative`.
        side === "top" ? "h-6" : "absolute inset-0 rotate-180 py-1 [writing-mode:vertical-rl]",
      )}
      data-testid={testId}
    >
      {name}
    </div>
  );
}

/** The number beside a row or column of the board, tinted while that row or column is live. */
function BoardAxisLabel({ line, scope }: { line: BoardLine; scope: "col" | "row" }) {
  return (
    <HeaderCellFrame
      align="center"
      className={cn("h-6 rounded-sm bg-row-alt p-0 text-sm font-bold text-foreground", line.isLive && "bg-done/20")}
      data-live={line.isLive || undefined}
      data-testid={line.testId}
      scope={scope}
    >
      {line.value}
    </HeaderCellFrame>
  );
}

/** What a cell shows about itself. Several can hold at once: a cell of the viewer's that won. */
export type BoardCellState = {
  /** Nobody holds it: a dashed, blank cell. */
  isEmpty: boolean;
  /** The viewer's own: shaded and outlined in the selected blue, as their rows are on other boards. */
  isMine: boolean;
  /** Held by what a link names: looks as the viewer's own do. */
  isLinked: boolean;
  /** It won something: gold. */
  isWon: boolean;
  /** It is winning what is being played now: outlined in the status green. */
  isNow: boolean;
  /** It lies on the row or column of what is being played now: tinted green. */
  isOnLiveLine: boolean;
};

export type BoardCellProps<TAnswer = never, TRequest = never> = {
  state: BoardCellState;
  /** The holder's short code, two or three letters (`formatEntryInitials`); empty for a cell nobody holds. Never a full name. */
  code: string;
  /** A corner tag: what it won ("Q1"), or "Now". */
  tag?: { label: string; tone: "won" | "now" };
  /** The cell in full, for a screen reader: its place, its holder and what it won. */
  name: string;
  /** Its column, counted from 0. */
  columnIndex: number;
  testId: string;
} & (
  /** A cell the viewer can take or give back: a pick choice, pressed while it is held. It stands in a `PickChoiceSet`. */
  | { pick: PickAction<TAnswer, TRequest>; peek?: undefined }
  /** A held cell that opens its holder: the holder's name and the cell's facts. */
  | { pick?: undefined; peek: { title: string; facts: readonly PeekFact[] } }
  /** A cell to look at only. */
  | { pick?: undefined; peek?: undefined }
);

/**
 * One cell of a `Board`. Give it what it shows as data (`state`, `code`, `tag`, and `name` for a
 * screen reader) and it is one of three things: with `pick`, a `PickChoice` that saves its own
 * press; with `peek`, a button that opens its holder on a tap, a hover or the keyboard; with
 * neither, a picture with a spoken name.
 *
 * Use it for: the cells of a `Board`, and nowhere else.
 */
export function BoardCell<TAnswer = never, TRequest extends WriteRequest = never>({ code, columnIndex, name, peek, pick, state, tag, testId }: BoardCellProps<TAnswer, TRequest>) {
  const { isEmpty, isLinked, isMine, isNow, isOnLiveLine, isWon } = state;
  const look = cn(
    "relative flex h-7 w-full items-center justify-center rounded-sm border text-xs font-semibold sm:h-10",
    isEmpty ? "border-dashed border-border bg-background" : "border-border bg-card text-muted-foreground",
    isOnLiveLine && "bg-done/10",
    (isMine || isLinked) && "border-2 border-selected bg-selected/15 font-bold text-foreground",
    isWon && "bg-accent/30 font-bold text-foreground",
    isNow && "text-foreground outline outline-2 -outline-offset-1 outline-done",
  );
  /** What the cell itself shows, wherever its press is drawn. */
  const cellMarks = {
    "data-empty": isEmpty || undefined,
    "data-live-line": isOnLiveLine || undefined,
  } as const;
  const marks = {
    ...cellMarks,
    "data-linked": isLinked || undefined,
    "data-mine": isMine || undefined,
    "data-now": isNow || undefined,
    "data-winner": isWon || undefined,
  } as const;
  const content = (
    <>
      {/* Its name says it in full. */}
      <span aria-hidden>{code}</span>
      {tag ? (
        <span
          className={cn(
            "pointer-events-none absolute -right-1 -top-1.5 z-10 rounded-sm px-0.5 text-2xs font-bold uppercase",
            tag.tone === "now" ? "bg-done text-done-foreground" : "bg-surface-inverse text-on-inverse",
          )}
        >
          {tag.label}
        </span>
      ) : null}
    </>
  );

  if (pick !== undefined) {
    return (
      <div className={look} {...cellMarks}>
        <CellPickChoice cell={{ column: columnIndex, isLinked, isMine, isNow, isWon, name }} isChosen={!isEmpty} pick={pick} testId={testId}>{content}</CellPickChoice>
      </div>
    );
  }
  if (peek !== undefined) {
    return (
      <DetailsPeekFrame
        className={look}
        icon={<span className="flex size-full items-center justify-center" data-testid={testId} {...marks}>{content}</span>}
        label={name}
        testId={`${testId}-peek`}
        trigger="cell"
      >
        <PeekCard facts={peek.facts} testId={`${testId}-card`} title={peek.title} />
      </DetailsPeekFrame>
    );
  }
  return <div aria-label={name} className={look} data-testid={testId} role="img" {...marks}>{content}</div>;
}
