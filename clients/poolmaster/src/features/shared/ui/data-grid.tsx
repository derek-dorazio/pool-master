import { displayString } from '@poolmaster/contract/display-strings';
import {
  flexRender,
  functionalUpdate,
  getCoreRowModel,
  getFilteredRowModel,
  type Column,
  type ColumnFiltersState,
  type SortingState,
  useReactTable,
} from "@tanstack/react-table";
import { Fragment, useEffect, useMemo, useRef, useState, type AnchorHTMLAttributes, type MouseEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { ChevronRight, Info, Maximize2 } from "lucide-react";
import { useInRouterContext, useSearchParams } from "react-router";
import { Button } from "./button";
import { cn } from "./class-names";
import { InputFrame } from "./form-field";
import { InfoPopover } from "./info-popover";
import { InlinePair, Row } from "./layout";
import { OnlyMineSwitch, type OnlyMineSwitchProps } from "./only-mine-switch";
import { ReadStates } from "./read-states";
import type { RowNoun } from "./row-count-text";
import { Tile } from "./tile";
import { FilterPicker, type FilterPickerProps } from "./filter-picker";
import { useListView, type ListViews } from "./list-views";
import { useRowFocus } from "./row-focus";
import { useAddressChoice } from "./use-address-choice";
import type { ReadsState } from "./use-reads";
import { ViewFilter } from "./view-filter";
import { DataGridCell } from "./data-grid-cell";
import { DataGridColumnFilter } from "./data-grid-column-filter";
import { DataGridFilterSummary } from "./data-grid-filter-summary";
import { DataGridSortButton } from "./data-grid-sort-button";
import {
  columnTypeClassName,
  columnTypeOf,
  getBlanksLastSortedRowModel,
  filtersResolvedAt,
  hasClockSpan,
  initialFilters,
  refuseColumns,
  searchFn,
  withGridFilters,
  type DataGridColumns,
} from "./data-grid-filters";
import { useDisplayPreferences } from "./display-preferences";
import { LinedUpDates } from "./lined-up-dates";
import { decodeGridState, encodeGridState, gridUrlColumns, type GridUrlState } from "./data-grid-url-state";

/** One search box across the grid's text columns (rules/ux-rules.md §12 rule 7). */
export type DataGridSearch = {
  /** Accessible name of the search box, e.g. "Find a member". */
  label: string;
  placeholder?: string;
  testId?: string;
  /**
   * Hears every change to the box, for a list the server searches (#1180): the caller asks the
   * server for the term, and the grid still narrows what came back.
   */
  onChange?: (term: string) => void;
};

/**
 * A "jump to my row" action (rules/ux-rules.md §12 rule 7): clears the search and filters,
 * scrolls to the row and highlights it. Needs
 * `getRowId`; the button shows only while the row is in the data.
 */
export type DataGridJumpToRow = {
  rowId: string;
  /** The button's text, e.g. "Jump to Casey Crushers". */
  label: string;
  testId?: string;
};

/**
 * The list's views, which the grid draws as a switch at the start of its own header, with the
 * search box at the end (rules/ux-rules.md §12 rule 7). Declared once, outside the component.
 *
 * With `shows`, a view is some of the rows the grid holds: give it every row, and it filters them
 * and counts each view. `shows` compares a field the API sent on the row with the view's value;
 * a view that needs working out is a fact the API adds. Without it, each view is a different
 * read: the page asks `useListView` which one is chosen and gives the grid that view's rows.
 */
export type DataGridViews<TData> = ListViews & {
  shows?(row: TData, view: string): boolean;
};

/**
 * A row drawn under a grid row while it is open, such as a leaderboard entry's games: one cell
 * per column, keyed by column id, so each piece of detail sits under the column it belongs to.
 * A column the row leaves out stays empty.
 */
export type DataGridDetailRow = {
  id: string;
  cells: Partial<Record<string, ReactNode>>;
  /**
   * One cell across every column from `fromColumnId` to the end, in place of their own: for a
   * line that reads across the row rather than under one column.
   */
  span?: { fromColumnId: string; content: ReactNode };
  testId?: string;
};

/**
 * A row's highlight: its background tinted and a bar at its left edge in the status colour, for a
 * list whose rows each stand somewhere (a start passed with no change: `danger`). `muted` greys a
 * row that needs nothing more.
 */
export type DataGridRowTone = "danger" | "warning" | "active" | "info" | "muted";

const ROW_TONE_CLASS: Record<DataGridRowTone, string> = {
  danger: "bg-[var(--status-danger-surface)] [box-shadow:inset_4px_0_0_var(--status-danger-border)]",
  warning: "bg-[var(--status-warning-surface)] [box-shadow:inset_4px_0_0_var(--status-warning-border)]",
  active: "[box-shadow:inset_4px_0_0_var(--status-active-border)]",
  info: "[box-shadow:inset_4px_0_0_var(--status-info-border)]",
  muted: "text-muted-foreground",
};

/** Where a grid's read stands, and what the grid says while it has no rows from it. */
export type DataGridWaits = {
  /** What did not load, when the shared sentence is too little. */
  failed?: string;
  /** What is loading, when the shared "Loading..." is too little. */
  loading?: string;
  state: ReadsState<unknown>;
  /** The waiting line is `-loading`, the failed one `-error`. */
  testId: string;
};

export type DataGridProps<TData> = {
  /**
   * A filterable column needs a text header: its filter is named by it, else by the raw column id.
   * A column whose `meta.options` names its fixed set of values filters by ticking them.
   */
  columns: DataGridColumns<TData>;
  data: TData[];
  emptyMessage: string;
  /** What one row is ("entry"), for the row count the grid prints above itself: "12 entries". */
  rowNoun: RowNoun;
  filterTestIdPrefix?: string;
  getRowId?: (row: TData, index: number) => string;
  rowTestId?: (row: TData, index: number) => string;
  /**
   * The row's quick actions, a `RowActionsMenu` ("⋯"), in a last column of its own. That column
   * stays pinned to the grid's right edge while a wide table scrolls sideways, so the "⋯" is in
   * reach on a phone without scrolling to it.
   */
  rowActions?: (row: TData) => ReactNode;
  /** Each row's highlight (`DataGridRowTone`), or none. */
  rowTone?: (row: TData) => DataGridRowTone | undefined;
  tableTestId?: string;
  /**
   * Forwarded to `useReactTable({ meta })`. Lets a caller keep its column
   * definitions referentially stable while editable cells read live draft state
   * off `table.options.meta` (per-row draft editors — plans/124 §6.3 golf
   * roster / field).
   */
  meta?: Record<string, unknown>;
  /** Whether each filterable column's header offers its filter. On by default. */
  showColumnFilters?: boolean;
  /** `scoreboard`: a leaderboard's header row, navy with gold column names. */
  headerTone?: "plain" | "scoreboard";
  /** The list's views, which put the views and the search in a header inside the grid's card. */
  views?: DataGridViews<TData>;
  /**
   * A filter that belongs to the chosen view, drawn just after the switch, such as History's
   * season. A filter for the whole page stays in the `PageHeader`.
   */
  viewFilter?: FilterPickerProps;
  /**
   * Where the read behind `data` stands. The grid draws it loading or failed in its card, in place
   * of the table, so the switch, the search and the count line stay put. `ListPage` and
   * `ListSection` give it; a page uses one of those.
   */
  waits?: DataGridWaits;
  /**
   * The "My entries" switch at the right end of the search row, for a list whose read takes "only
   * mine": the page holds the choice and hands it to its read, and the API answers the narrowed
   * rows. The page never narrows them. Give it only while the list holds something of the viewer's.
   */
  onlyMine?: OnlyMineSwitchProps;
  /**
   * The rows drawn under a row, such as an opened leaderboard entry's games; none while it is
   * closed. The caller decides which rows are open.
   */
  detailRows?: (row: TData) => readonly DataGridDetailRow[];
  /**
   * A row to open the grid on, such as the entry a link names: once it is among the rows, the
   * grid highlights it as a jump does and scrolls it into view, once per id.
   * An id the grid doesn't hold is ignored.
   */
  landOnRowId?: string | null;
  /**
   * The page link's query parameter that keeps this grid's filters and sort (#1842), so a
   * filtered grid can be bookmarked or shared; `grid` unless set. A page with two grids gives
   * each its own.
   */
  urlKey?: string;
  /**
   * Hears the column filters the grid shows, on its first render and after every change, for a
   * page whose read depends on them, such as Activity asking the server for the window its
   * Started filter covers. The grid still narrows what it holds.
   */
  onFiltersChange?: (filters: ColumnFiltersState) => void;
} & (
  | {
      /** A search box above the grid matching any text column. Off by default. */
      search?: DataGridSearch;
      searchTerm?: never;
      jumpToRow?: DataGridJumpToRow;
    }
  | {
      /**
       * The term from a search box the page draws itself, such as in its `PageHeader`'s right
       * slot. The grid narrows to it as it would to its own box. A jump to a row can't clear a
       * box the grid doesn't own, so the two never go together.
       */
      searchTerm: string;
      search?: never;
      jumpToRow?: never;
    }
) & (
  | {
      /**
       * Where a row leads: the whole row opens it (rules/ux-rules.md §12), its first cell is the
       * link a keyboard reaches, and a › at its right end says so. Buttons, links and menus
       * inside the row keep their own clicks. Null for a row whose page is gone.
       */
      getRowLink?: (row: TData) => string | null;
      getRowLinkProps?: (
        row: TData,
      ) => Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href">;
      openRowDialog?: never;
    }
  | {
      /**
       * Opens a row's details in a dialog: the whole row opens it, and a ⤢ button at its right
       * end is the way in a keyboard reaches. A row leads to a page or opens a dialog, never both.
       */
      openRowDialog: (row: TData) => void;
      getRowLink?: never;
      getRowLinkProps?: never;
    }
);

/**
 * The words a column's filter box names it by: its header when that is text, else its id. A header
 * drawn by a function is rendered as a component, so it is never called or turned into a string
 * here, which would print its source; a column that needs words of its own gives a text header.
 */
function filterLabel(header: unknown, columnId: string): string {
  return typeof header === "string" ? header : columnId;
}

/**
 * A pinned cell sits over the cells scrolling under it, which also makes it a stacking layer of its
 * own: a callout opened inside it, such as a name's (i), would be drawn under the pinned cells of
 * the rows below. So a cell goes over the other pinned ones while something in it is open.
 */
const PINNED_CELL_LAYER = "z-[1] has-[[aria-expanded=true]]:z-[2]";
/** A column pinned at the start: stuck to the left edge. */
const PINNED_START_CELL = `sticky left-0 ${PINNED_CELL_LAYER}`;
/** A pinned body cell's solid fill, with the row's hover laid over it like the cells around it. */
const PINNED_BODY_SURFACE =
  "bg-card group-hover:[background-image:linear-gradient(var(--table-row-hover-surface),var(--table-row-hover-surface))]";

/**
 * The row actions' column: pinned to the right edge. Its left
 * edge shows where they pass under it, so a wide grid's last column reads as scrolled, not cut
 * off (#2699).
 */
const PINNED_END_CELL = `sticky right-0 ${PINNED_CELL_LAYER} border-l border-border/60 text-right`;
/** The classes that leave a column off the screens its `screen` excludes. */
const SCREEN_CELL = { wide: "max-sm:hidden", foldsUnderName: "max-sm:hidden", phone: "sm:hidden" } as const;

function screenCellClass(screen: keyof typeof SCREEN_CELL | undefined): string | undefined {
  return screen === undefined ? undefined : SCREEN_CELL[screen];
}
/** The header's tint laid over the card, so the pinned header cell is solid in both themes. */
const PINNED_PLAIN_HEADER_SURFACE =
  "bg-card [background-image:linear-gradient(var(--table-header-surface),var(--table-header-surface))]";

/**
 * A detail row's cells, one per column up to its span, then the span as one cell across the rest.
 */
function detailCells<TData>(columns: Column<TData>[], detail: DataGridDetailRow): Array<{ column: Column<TData>; colSpan: number }> {
  const spanStart = detail.span ? columns.findIndex((column) => column.id === detail.span?.fromColumnId) : -1;
  if (spanStart < 0) {
    return columns.map((column) => ({ column, colSpan: 1 }));
  }
  return [
    ...columns.slice(0, spanStart).map((column) => ({ column, colSpan: 1 })),
    { column: columns[spanStart], colSpan: columns.length - spanStart },
  ];
}

/** Something in a row that takes its own click, so a click on it never opens the row. */
/** How often a date span that moves with the clock is resolved again while the grid is open (#1852). */
const SPAN_REFRESH_MS = 60_000;

const OWN_CLICK_SELECTOR = "a, button, input, select, textarea, label, [role='menuitem']";

/**
 * A click on a linked row opens it through the row's link, as if the link were clicked: the
 * router moves, and the link's own `onClick` runs. A row that opens a dialog does the same
 * through its ⤢ button. A click on a control in the row, one that
 * reaches the row from a dialog or menu drawn elsewhere on the page, or the end of selecting the
 * row's text does not.
 */
function openRowFromClick(event: MouseEvent<HTMLTableRowElement>) {
  const target = event.target;
  if (!(target instanceof Element) || !event.currentTarget.contains(target)) {
    return;
  }
  if (target.closest(OWN_CLICK_SELECTOR) || window.getSelection()?.toString()) {
    return;
  }
  event.currentTarget.querySelector<HTMLElement>("a[data-row-link], button[data-row-dialog]")?.click();
}

/** Whether two grid states show the same rows in the same order. */
function sameState(left: GridUrlState, right: GridUrlState): boolean {
  return encodeGridState(left) === encodeGridState(right);
}

/** The screens a column is left on, as a cell says it: a column that folds under the name stands alone on a wide screen only. */
function screenOf(screen: keyof typeof SCREEN_CELL | undefined): "wide" | "phone" | undefined {
  return screen === "foldsUnderName" ? "wide" : screen;
}

/** What a header tells a screen reader about its column's sort. */
const ARIA_SORT: Record<string, "ascending" | "descending" | undefined> = { asc: "ascending", desc: "descending" };

/** Where the grid keeps its filters and sort in the page link; none outside a router. */
type GridUrlBinding = { value: string | null; write: (next: string | null) => void };

/**
 * A table that needs search, sorting or filters. It never pages: every row shows, and filters and
 * search narrow them. Above it the grid prints its row count, "12 entries", or "5 of 12 entries"
 * while a filter or the search narrows it; no page prints one of its own beside it.
 *
 * - Props that matter: `rowNoun` (required: what one row is, a `page.shared.gridRow…` display
 *   string with `_one` / `_other` forms; add one there for a new kind of row); `search` (one box
 *   over every text column and all of a name's words) or the header's `searchTerm`; `views` (the
 *   list switch in the card's header, see *The list switch*), `viewFilter` (a `FilterPicker`'s
 *   props, beside the views, for the chosen one), `onlyMine` (the "My entries" switch at the end of
 *   the search row, for a read that takes it) and `waits` (where the rows' read
 *   stands, which `ListPage` and `ListSection` give); `showColumnFilters` (on by default: each filterable header
 *   shows a funnel). A list that can grow to hundreds of rows uses `search`. Each column states
 *   its type in `meta.type` (`DataGridColumnType`): `text`, `enum`, `boolean` (`nullable` adds
 *   (Blank)), `number`, `date`, `datetime` or `dateRange` (`direction` required, `format` words or
 *   numeric, `blank` for an empty cell's words). `text` takes a `detail`, one fact in a muted line
 *   under it, such as a `labelledDate` ("Entries close Apr 9"). Or a kind the grid draws whole: `name` (what the
 *   row is, with its link, one line under it, "Yours" and an (i)), `status` (an enum's badge),
 *   `figure` (a place, points or total in the API's own text), `count` (a number that opens
 *   what it counts), `team` (a team picked in a bracket, marked right or wrong) or `movement` (places
 *   gained or lost, said in words to a screen reader; not sorted). The accessor returns the real value, and the grid writes
 *   number and date cells itself, and the whole of a `name`, `status`, `figure`, `count`, `team` or `movement` cell,
 *   whose column gives no `cell`; a column without a type neither sorts nor filters. An `enum`
 *   column gives its shared enum's `order` and `label`, or `values` in their natural order, plus
 *   `initial` for a starting filter and `manyPerCell` for a cell holding a list. The list gets a
 *   search box above eight values: a short list is read at a glance, and a box there is one more
 *   thing to skip. Blank cells (nothing, null, an empty word or range) sort last both ways. Clear
 *   all filters clears everything, a column's `initial` selection included. `initial` is read
 *   once, when the grid first renders. `meta.info` gives a column an (i) after its name.
 *   `meta.screen` says where a column shows: `wide` or `phone` alone, or `foldsUnderName`, which
 *   draws the same cell under the row's `name` on a phone (one column at most), so a page never
 *   repeats a column in the name's `detail`.
 *   `getRowLink` (a › at the row's end) or `openRowDialog` (a ⤢ button there) makes the whole row
 *   open its page or dialog; the icon shares the pinned last column with `rowActions`. Inside a
 *   router the grid keeps its column filters and sort in the page link (a parameter named by
 *   `urlKey`, `grid` unless set), so a filtered grid can be bookmarked or shared; a page with two
 *   grids gives each its own `urlKey`. Apply and sort push a step Back returns from; a link the
 *   grid can't use is ignored. A date filter keeps its span, so "Past 2 hours" is resolved again
 *   when the link opens, and each minute while the grid stays open; a picked range is fixed.
 */
export function DataGrid<TData>(props: DataGridProps<TData>) {
  // Views live in the address, so a grid that has them needs the router.
  return useInRouterContext() || props.views ? <RoutedDataGrid {...props} /> : <DataGridBody {...props} url={null} />;
}

/** Whether the grid's rows are there to count: always for a grid given rows alone, never while its read loads or has failed. */
function hasRowsToCount(waits: DataGridWaits | undefined): boolean {
  return waits === undefined || waits.state.status === "ready";
}

/** The table once its read is there, and where the read stands until then; a grid given rows alone waits on nothing. */
function GridRows({ children, waits }: { children: ReactNode; waits: DataGridWaits | undefined }) {
  if (waits === undefined) return children;
  return <ReadStates failed={waits.failed} loading={waits.loading} rows={3} size="inline" state={waits.state} testId={waits.testId}>{() => children}</ReadStates>;
}

/** The switch over the grid's rows: which view the address has chosen, and each view's count where the grid holds them all. */
function GridViewSwitch<TData>({ data, isCounted, rowNoun, views }: { data: TData[]; isCounted: boolean; rowNoun: RowNoun; views: DataGridViews<TData> }) {
  const [, choose] = useAddressChoice(views.param, views.choices.map((view) => view.value));
  return (
    <ViewFilter
      aria-label={views.label}
      onChange={choose}
      options={views.choices.map(({ label, testId, value }) => ({
        count: views.shows && isCounted ? { noun: rowNoun, total: data.filter((row) => views.shows?.(row, value)).length } : undefined,
        label,
        testId,
        value,
      }))}
      value={useListView(views)}
    />
  );
}

/** The grid on the view the address has chosen: that view's rows, and its own line when it has none. */
function ViewedDataGrid<TData>({ views, ...props }: DataGridProps<TData> & { url: GridUrlBinding; views: DataGridViews<TData> }) {
  const { data, emptyMessage } = props;
  const chosen = useListView(views);
  const rows = useMemo(() => (views.shows ? data.filter((row) => views.shows?.(row, chosen)) : data), [chosen, data, views]);
  const empty = views.choices.find((view) => view.value === chosen)?.empty;
  return (
    <DataGridBody
      {...props}
      data={rows}
      emptyMessage={rows.length === 0 ? empty ?? emptyMessage : emptyMessage}
      viewSwitch={<GridViewSwitch data={data} isCounted={hasRowsToCount(props.waits)} rowNoun={props.rowNoun} views={views} />}
    />
  );
}

/** The address parameter a grid keeps its sort and filters in, unless its page names one. */
const DEFAULT_URL_KEY = "grid";

function RoutedDataGrid<TData>(props: DataGridProps<TData>) {
  const key = props.urlKey ?? DEFAULT_URL_KEY;
  const [searchParams, setSearchParams] = useSearchParams();
  const url: GridUrlBinding = {
    value: searchParams.get(key),
    // A new filter or sort is a step Back returns from, so it pushes; other parameters stay.
    write: (next) =>
      setSearchParams((current) => {
        const params = new URLSearchParams(current);
        if (next === null) params.delete(key);
        else params.set(key, next);
        return params;
      }),
  };
  const { views } = props;
  return views ? <ViewedDataGrid {...props} url={url} views={views} /> : <DataGridBody {...props} url={url} />;
}

function DataGridBody<TData>({
  columns,
  data,
  emptyMessage,
  rowNoun,
  filterTestIdPrefix = "data-grid-filter",
  getRowId,
  getRowLink,
  getRowLinkProps,
  openRowDialog,
  rowTestId,
  rowActions,
  rowTone,
  tableTestId,
  meta,
  search,
  searchTerm,
  showColumnFilters = true,
  jumpToRow,
  headerTone = "plain",
  viewFilter,
  viewSwitch,
  waits,
  onlyMine,
  detailRows,
  landOnRowId = null,
  onFiltersChange,
  url,
  urlKey = DEFAULT_URL_KEY,
}: DataGridProps<TData> & { url: GridUrlBinding | null; viewSwitch?: ReactNode }) {
  // Null until the first render reads the link, or else which enumerated columns start on some
  // values only.
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState | null>(null);
  const preferences = useDisplayPreferences();
  const rowsHaveLinks = getRowLink !== undefined;
  const gridColumns = useMemo(() => {
    refuseColumns(columns, { rowsHaveLinks });
    return withGridFilters(columns);
  }, [columns, rowsHaveLinks]);
  const globalFilterFn = useMemo(() => searchFn(gridColumns), [gridColumns]);
  const [ownSearchTerm, setOwnSearchTerm] = useState("");
  const globalFilter = searchTerm ?? ownSearchTerm;
  const [sorting, setSorting] = useState<SortingState>([]);

  // The last row jumped to: it stays highlighted until the next jump.
  const [jumpedRowId, setJumpedRowId] = useState<string | null>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  // The row the grid last landed on (`landOnRowId`), so a later render leaves the viewer's scroll alone.
  const [landedRowId, setLandedRowId] = useState<string | null>(null);
  useEffect(() => {
    if (landedRowId === null) {
      return;
    }
    tableRef.current
      ?.querySelector(`[data-row-id="${CSS.escape(landedRowId)}"]`)
      ?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [landedRowId]);

  const table = useReactTable({
    data,
    columns: gridColumns,
    meta,
    // A click sorts ascending, then descending, then not at all, one column at a time. Blank
    // cells sort last whichever way (`getBlanksLastSortedRowModel`).
    sortDescFirst: false,
    enableMultiSort: false,
    state: {
      columnFilters: columnFilters ?? [],
      globalFilter,
      sorting,
    },
    globalFilterFn,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getBlanksLastSortedRowModel(),
    onColumnFiltersChange: (updater) => {
      keep({ sorting, filters: functionalUpdate(updater, columnFilters ?? []) });
    },
    onGlobalFilterChange: (updater: string) => {
      setOwnSearchTerm(updater);
    },
    onSortingChange: (updater) => {
      keep({ sorting: functionalUpdate(updater, sorting), filters: columnFilters ?? [] });
    },
    getRowId,
  });

  // What the grid shows with nothing in the link: no sort, and the columns' `initial`
  // selections. It is read once, on the first render; a column that gains an `initial` later
  // (columns built after the data loads) does not apply it.
  const [startState, setStartState] = useState<GridUrlState | null>(null);
  // The link's value the grid last showed, so Back and Forward, which change it, are followed.
  const [shownUrlValue, setShownUrlValue] = useState<string | null>(null);
  const restore = (value: string | null, start: GridUrlState) => {
    const fromLink = decodeGridState(value, gridUrlColumns(table.getAllLeafColumns(), showColumnFilters), preferences);
    setShownUrlValue(value);
    setColumnFilters(fromLink?.filters ?? start.filters);
    setSorting(fromLink?.sorting ?? start.sorting);
  };
  if (startState === null) {
    const start = { sorting: [], filters: initialFilters(table, preferences) };
    setStartState(start);
    restore(url?.value ?? null, start);
  } else if (url && url.value !== shownUrlValue) {
    restore(url.value, startState);
  }

  // A date span that moves with the clock ("Past 2 hours", "Today") is resolved again each minute
  // while the grid is open (#1852); the link keeps the span, so it is left alone.
  const clockSpan = columnFilters !== null && hasClockSpan(columnFilters);
  useEffect(() => {
    if (!clockSpan) return;
    const tick = setInterval(() => {
      setColumnFilters((current) => (current === null ? current : filtersResolvedAt(current, Date.now(), preferences)));
    }, SPAN_REFRESH_MS);
    return () => clearInterval(tick);
  }, [clockSpan, preferences]);

  // The latest listener, so a caller passing a new function each render hears each change once.
  const onFiltersChangeRef = useRef(onFiltersChange);
  onFiltersChangeRef.current = onFiltersChange;
  useEffect(() => {
    if (columnFilters !== null) onFiltersChangeRef.current?.(columnFilters);
  }, [columnFilters]);

  /** Shows a new sort or set of filters and keeps it in the link; the start state keeps none. */
  function keep(next: GridUrlState) {
    setColumnFilters(next.filters);
    setSorting(next.sorting);
    if (!url) return;
    const value = startState !== null && sameState(next, startState) ? null : (encodeGridState(next) ?? "{}");
    setShownUrlValue(value);
    url.write(value);
  }

  // The pinned header cell needs a solid fill, or the column names scroll through it.
  // The pinned last column: the row's actions, then the › or ⤢ that says what the row opens.
  const hasEndColumn = Boolean(rowActions ?? getRowLink ?? openRowDialog);
  const pinnedHeaderSurface = headerTone === "scoreboard" ? "bg-surface-inverse" : PINNED_PLAIN_HEADER_SURFACE;
  const headerGroups = table.getHeaderGroups();
  const rows = table.getRowModel().rows;
  const rowFocus = useRowFocus(tableRef);
  const visibleColumnCount = useMemo(
    () => table.getVisibleLeafColumns().length + (hasEndColumn ? 1 : 0),
    [hasEndColumn, table],
  );

  const canJump = jumpToRow !== undefined && table.getCoreRowModel().rows.some((row) => row.id === jumpToRow.rowId);

  // Each step renders before the next reads it: clearing the search and filters puts the row in
  // the table to scroll to. A repeat jump scrolls again; a sort never does.
  const jump = (rowId: string) => {
    flushSync(() => {
      setOwnSearchTerm("");
      keep({ sorting, filters: [] });
    });
    if (!table.getRowModel().rows.some((row) => row.id === rowId)) {
      return;
    }
    flushSync(() => {
      setJumpedRowId(rowId);
    });
    tableRef.current
      ?.querySelector(`[data-row-id="${CSS.escape(rowId)}"]`)
      ?.scrollIntoView({ block: "center", behavior: "smooth" });
  };

  if (landOnRowId !== null && landOnRowId !== landedRowId && table.getRowModel().rows.some((row) => row.id === landOnRowId)) {
    setLandedRowId(landOnRowId);
    setJumpedRowId(landOnRowId);
  }

  const searchBox = search ? (
    <InputFrame
      aria-label={search.label}
      className={viewSwitch ? undefined : "max-w-sm"}
      data-testid={search.testId}
      onChange={(event) => {
        table.setGlobalFilter(event.target.value);
        search.onChange?.(event.target.value);
      }}
      placeholder={search.placeholder ?? search.label}
      type="search"
      value={globalFilter}
    />
  ) : null;
  const jumpButton = jumpToRow && canJump ? (
    <Button
      data-testid={jumpToRow.testId}
      onClick={() => jump(jumpToRow.rowId)}
      size="sm"
      variant="secondary"
    >
      {jumpToRow.label}
    </Button>
  ) : null;

  const onlyMineSwitch = onlyMine ? <OnlyMineSwitch {...onlyMine} /> : null;

  return (
    <div className="grid gap-3">
      {!viewSwitch && (search || canJump || onlyMineSwitch) ? (
        <Row gap="normal" justify="between">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3">
            {searchBox}
            {jumpButton}
          </div>
          {onlyMineSwitch}
        </Row>
      ) : null}
      <DataGridFilterSummary
        countTestId={tableTestId ? `${tableTestId}-row-count` : "data-grid-row-count"}
        isCounted={hasRowsToCount(waits)}
        labelOf={(columnId) => filterLabel(table.getColumn(columnId)?.columnDef.header, columnId)}
        rowNoun={rowNoun}
        table={table}
        testId={`${filterTestIdPrefix}-summary`}
      />
      <Tile padding="none">
        {viewSwitch ? (
          // The views read from the left and the search sits at the right; on a phone the search
          // takes its own line under the views.
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border px-4 py-2">
            <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
              {viewSwitch}
              {viewFilter ? <FilterPicker {...viewFilter} /> : null}
            </div>
            {searchBox || jumpButton || onlyMineSwitch ? (
              <div className="flex w-full items-center gap-2 sm:w-auto">
                {searchBox ? <div className="min-w-0 flex-1 sm:w-64 sm:flex-none">{searchBox}</div> : null}
                {jumpButton}
                {onlyMineSwitch}
              </div>
            ) : null}
          </div>
        ) : null}
        <GridRows waits={waits}>
          {/* `relative` makes the scroller the containing block of the sort buttons' screen-reader
              text (absolutely placed): without it that text escapes the scroller and widens the page. */}
          <div className="relative overflow-x-auto">
            <table
              className="min-w-full border-collapse text-left text-sm"
              data-testid={tableTestId}
              ref={tableRef}
            >
              <thead>
                {headerGroups.map((headerGroup) => (
                  <tr
                    className={cn(
                      "border-b border-border text-xs uppercase",
                      headerTone === "scoreboard"
                        ? "bg-surface-inverse text-accent"
                        : "bg-[var(--table-header-surface)] text-muted-foreground",
                    )}
                    data-surface={headerTone === "scoreboard" ? "inverse" : undefined}
                    key={headerGroup.id}
                  >
                    {headerGroup.headers.map((header) => {
                      const { column } = header;
                      const canFilter = showColumnFilters && column.getCanFilter();
                      const name = flexRender(column.columnDef.header, header.getContext());
                      const columnInfo = column.columnDef.meta?.info;
                      const info = columnInfo ? (
                        <InfoPopover
                          icon={<Info aria-hidden className="size-3.5" />}
                          label={displayString('page.shared.aboutLabel', { label: filterLabel(column.columnDef.header, column.id) })}
                          look="tooltip"
                          testId={`data-grid-info-${column.id}`}
                          trigger="inline"
                        >
                          <span className="block text-left text-sm font-normal normal-case leading-snug tracking-normal">
                            {columnInfo}
                          </span>
                        </InfoPopover>
                      ) : null;

                      return (
                        <th
                          aria-sort={ARIA_SORT[String(column.getIsSorted())]}
                          className={cn(
                            "group/header px-4 py-3 font-medium",
                            columnTypeOf(column)?.kind === "number" && "text-right",
                            column.columnDef.meta?.pinned === "start" && [PINNED_START_CELL, pinnedHeaderSurface],
                            screenCellClass(column.columnDef.meta?.screen),
                          )}
                          data-pinned={column.columnDef.meta?.pinned}
                          data-screen={screenOf(column.columnDef.meta?.screen)}
                          key={header.id}
                        >
                          {header.isPlaceholder ? null : (
                            <InlinePair>
                              {column.getCanSort() ? (
                                <DataGridSortButton
                                  direction={column.getIsSorted()}
                                  info={info}
                                  onClick={() => column.toggleSorting(undefined, false)}
                                  testId={`data-grid-sort-${column.id}`}
                                  tone={headerTone}
                                >
                                  {name}
                                </DataGridSortButton>
                              ) : (
                                <>
                                  {name}
                                  {info}
                                </>
                              )}
                              {canFilter ? (
                                <DataGridColumnFilter
                                  column={column}
                                  label={filterLabel(column.columnDef.header, column.id)}
                                  table={table}
                                  testId={`${filterTestIdPrefix}-${column.id}`}
                                />
                              ) : null}
                            </InlinePair>
                          )}
                        </th>
                      );
                    })}
                    {hasEndColumn ? (
                      <th className={cn(PINNED_END_CELL, "w-px px-2 py-3", pinnedHeaderSurface)} data-pinned="end" key="row-actions">
                        <span className="sr-only">{rowActions ? displayString('page.shared.dataGridActions') : displayString('page.shared.dataGridOpen')}</span>
                      </th>
                    ) : null}
                  </tr>
                ))}
              </thead>
              <tbody>
                {rows.length > 0 ? (
                  rows.map((row, index) => {
                    const link = getRowLink?.(row.original);
                    const linkProps = getRowLinkProps?.(row.original);
                    const tone = rowTone?.(row.original);

                    return (
                      <Fragment key={row.id}>
                        <tr
                          aria-current={row.id === jumpedRowId ? "true" : undefined}
                          className={cn(
                            "group border-b border-border/70 align-top text-foreground transition hover:bg-[var(--table-row-hover-surface)]",
                            link && "cursor-pointer",
                            tone !== undefined && ROW_TONE_CLASS[tone],
                            row.id === jumpedRowId && "bg-[var(--status-active-surface)]",
                          )}
                          data-row-id={row.id}
                          data-row-tone={tone}
                          data-testid={rowTestId?.(row.original, index)}
                          onClick={link || openRowDialog ? openRowFromClick : undefined}
                          {...rowFocus}
                        >
                          {row.getVisibleCells().map((cell) => (
                            <td
                              className={cn(
                                "px-4 py-4",
                                columnTypeClassName(columnTypeOf(cell.column)),
                                cell.column.columnDef.meta?.pinned === "start" && [PINNED_START_CELL, PINNED_BODY_SURFACE],
                                screenCellClass(cell.column.columnDef.meta?.screen),
                              )}
                              data-pinned={cell.column.columnDef.meta?.pinned}
                              data-screen={screenOf(cell.column.columnDef.meta?.screen)}
                              key={cell.id}
                            >
                              <LinedUpDates.Provider value>
                                <DataGridCell
                                  cell={cell}
                                  gridTestId={tableTestId}
                                  gridUrlKey={urlKey}
                                  rowLink={link && cell.column.id === row.getVisibleCells()[0]?.column.id ? { ...linkProps, to: link } : undefined}
                                />
                              </LinedUpDates.Provider>
                            </td>
                          ))}
                          {hasEndColumn ? (
                            <td
                              className={cn(
                                PINNED_END_CELL,
                                "w-px bg-card px-2 py-3 group-hover:[background-image:linear-gradient(var(--table-row-hover-surface),var(--table-row-hover-surface))]",
                              )}
                              data-pinned="end"
                              data-testid="data-grid-row-actions"
                            >
                              <span className="inline-flex items-center justify-end gap-1">
                                {rowActions?.(row.original)}
                                {link ? (
                                  <ChevronRight
                                    aria-hidden="true"
                                    className="size-4 text-muted-foreground"
                                    data-testid="data-grid-row-opens-page"
                                  />
                                ) : null}
                                {openRowDialog ? (
                                  <button
                                    aria-label={displayString('page.shared.dataGridOpenDetails')}
                                    className="inline-flex rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground focus-ring"
                                    data-row-dialog=""
                                    data-testid="data-grid-row-opens-dialog"
                                    onClick={() => openRowDialog(row.original)}
                                    type="button"
                                  >
                                    <Maximize2 aria-hidden="true" className="size-4" />
                                  </button>
                                ) : null}
                              </span>
                            </td>
                          ) : null}
                        </tr>
                        {detailRows?.(row.original).map((detail) => (
                          <tr
                            className="border-b border-border/40 align-top text-sm text-foreground"
                            data-testid={detail.testId}
                            key={`${row.id}-${detail.id}`}
                          >
                            {detailCells(row.getVisibleCells().map((cell) => cell.column), detail).map(({ column, colSpan }) => (
                              <td
                                className={cn(
                                  "px-4 py-2",
                                  column.columnDef.meta?.pinned === "start" && [PINNED_START_CELL, "bg-card"],
                                  screenCellClass(column.columnDef.meta?.screen),
                                )}
                                colSpan={colSpan}
                                data-pinned={column.columnDef.meta?.pinned}
                                data-screen={screenOf(column.columnDef.meta?.screen)}
                                key={column.id}
                              >
                                {detail.span?.fromColumnId === column.id ? detail.span.content : detail.cells[column.id]}
                              </td>
                            ))}
                            {hasEndColumn ? <td className={cn(PINNED_END_CELL, "bg-card")} data-pinned="end" /> : null}
                          </tr>
                        ))}
                      </Fragment>
                    );
                  })
                ) : (
                  <tr>
                    <td
                      className="px-4 py-6 text-muted-foreground focus-ring-inset"
                      colSpan={visibleColumnCount}
                      data-rows-empty=""
                      tabIndex={-1}
                    >
                      {emptyMessage}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </GridRows>
      </Tile>
    </div>
  );
}
