/**
 * What DataGrid reads from a column's `meta` (TanStack's ColumnMeta, merged here). A declaration
 * file, because the merge must repeat TanStack's own type parameters, which this interface does
 * not use.
 */
import type { RowData } from "@tanstack/react-table";
import type { DataGridColumnType } from "./data-grid-filters";

declare module "@tanstack/react-table" {
  interface ColumnMeta<TData extends RowData, TValue> {
    /**
     * `start`: the column stays pinned to the grid's left edge while the rest scroll sideways
     * under it, such as a leaderboard's Entry column on a phone.
     */
    pinned?: "start";
    /**
     * Which screens show the column, header and cells (#2699). Every screen when absent.
     * - `wide`: left out on a phone, which can do without it.
     * - `foldsUnderName`: a column of its own on a wide screen; on a phone the grid draws the same
     *   cell as muted lines under the row's `name`, after the name's own detail. One column at most.
     * - `phone`: only on a phone, such as a total moved up beside the name so it never scrolls away.
     */
    screen?: "wide" | "foldsUnderName" | "phone";
    /**
     * What the column holds and why, in one or two plain sentences of product copy: a small (i)
     * after the column's name shows it. Explanations live only here, never as text on the page.
     */
    info?: string;
    /**
     * What the column holds (`DataGridColumnType`): text, a value from a fixed set, yes/no, a
     * number, a date or a date range, or the row's name, a status or a figure. The grid supplies
     * its filter, its sort and its cell. A column with no type neither sorts nor filters.
     */
    type?: DataGridColumnType<TData>;
  }
}
