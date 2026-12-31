import type { ReactNode } from "react";
import { cn } from "./class-names";

/**
 * The parts of a game board drawn as a grid of small cells, such as the 10x10 squares board
 * (#1758): the navy team bands along its edges, the numbers beside the rows and columns, and the
 * cells, each holding a short code and perhaps a corner tag. The cells are small enough for the
 * whole board to fit a phone, so a cell never holds a full name: that goes in a `DetailsPeek`
 * with `trigger="cell"` around it. A page composes these into its own table and decides what a
 * cell means; the look stays here.
 */

/**
 * A navy band naming a team: across the top of the board, or down its side.
 *
 * - Use when: every cell must show at once on a phone, so a cell holds a code (an entry's initials
 *   from `formatEntryInitials`), never a full name.
 * - Don't use when: the rows are things with names and figures; that is a `SimpleTable` or a
 *   `DataGrid`.
 * - Props that matter: the page builds its own `SimpleTable` and draws each cell with
 *   `boardCellClassName({ isEmpty, isMine, isWon, isNow, isOnLiveLine })` (the viewer's own are
 *   shaded blue, winners gold, the live one outlined green) and `BoardCellContent` (`code`, and a
 *   corner `tag` such as "Q1" or "Now"). A cell that opens its holder is a `DetailsPeek` with
 *   `trigger="cell"`; one the viewer acts on is a `Button` with `size="cell"` inside a frame drawn
 *   with the cell's class. `BoardBand` goes across the top or, in a `relative` cell spanning the
 *   rows, down the side.
 */
export function BoardBand({ name, side, testId }: { name: string; side: "top" | "left"; testId: string }) {
  return (
    <div
      className={cn(
        "flex items-center justify-center truncate rounded-sm bg-surface-inverse px-1 text-xs font-bold uppercase tracking-label text-on-inverse",
        // Down the side it fills its cell, which spans the rows, without setting their height:
        // the cell needs `relative`.
        side === "top" ? "h-6" : "absolute inset-0 rotate-180 py-1 [writing-mode:vertical-rl]",
      )}
      data-testid={testId}
    >
      {name}
    </div>
  );
}

/**
 * What a board cell holds: its short code, hidden from screen readers since the cell's name says
 * it in full, and a corner tag, such as the period it won ("Q1") or "Now".
 */
export function BoardCellContent({ code, tag }: { code: string; tag?: { label: ReactNode; tone: "won" | "now" } }) {
  return (
    <>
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
}
