import { displayString } from "@poolmaster/contract/display-strings";
import type { QueryKey } from "@tanstack/react-query";
import { use, useCallback, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import type { ActionData } from "./action-data";
import { DataGrid, type DataGridProps, type DataGridViews } from "./data-grid";
import type { DataGridColumns } from "./data-grid-filters";
import type { ListView, ListViews } from "./list-views";
import { Page, type PageFacts } from "./page";
import { RowActionsMenu } from "./row-actions-menu";
import type { RowNoun } from "./row-count-text";
import { frameAnswers, FrameReads } from "./frame-reads";
import { ReadStates } from "./read-states";
import { RowsLeaving } from "./row-focus";
import { EmptyState } from "./state";
import { useListCreate, type ListCreate } from "./use-list-create";
import { useReads, type ReadsState } from "./use-reads";

/** The rows of a view that is a read of its own, with whether the API says no view has any. */
type ViewRows<TRow> = { rows: TRow[]; noneInAnyView: boolean };

/**
 * A list's read: its generated query options, whose `select` gives the rows in the API's order. A
 * view that is a read of its own also passes on the answer's `noneInAnyView`, where it has one.
 */
type ListRead<TRow> = {
  queryKey: QueryKey;
  queryFn?: unknown;
  select?: (answer: never) => TRow[] | ViewRows<TRow>;
};

/** A list that has never held anything: what is not there yet, and how to begin. */
type FirstUse = { title: string; body: string };

type EmptyWords<TRow> =
  /** What the list says when it holds nothing; words of its own cover a search that matches nothing. */
  | { empty: string; firstUse?: never; viewFilter?: never; views?: never }
  /** A list people begin by adding to, which says so in place of an empty table. */
  | { empty?: never; firstUse: FirstUse; viewFilter?: never; views?: never }
  | {
      empty?: never;
      /**
       * What the list says when no view has a row, in place of the switch, the search and the
       * table, which would control nothing. It names the header's Create and never repeats it.
       */
      firstUse?: FirstUse;
      /** A filter of the chosen view, such as History's season. */
      viewFilter?: DataGridProps<TRow>["viewFilter"];
      /**
       * Two to four views of the list, each with its own `empty` words, declared once outside the
       * page. With `shows`, a view is some of the read's rows; without it the page asks
       * `useListView` which is chosen and gives that view's `read`.
       */
      views: ListViews<string, ListView & { empty: string }> & Pick<DataGridViews<TRow>, "shows">;
    };

type RowMenu<TRow> =
  | { rowActions?: never; rowName?: never }
  | {
      /** The row's "⋯" as data; none for a row with no quick action. Each is made with `actionOf`. */
      rowActions: (row: TRow) => ActionData[];
      /** What the "⋯" says it is for: "Actions for Masters Pool". */
      rowName: (row: TRow) => string;
    };

/**
 * What tells one row from another: its `id`. A row the API knows by another key of its own (a
 * year, a provider's code) says which with `rowId`, as text. It is one value the row already has,
 * never two joined: a row that needs two is a gap in the API's answer.
 */
type RowKey<TRow> = [TRow] extends [{ id: string }] ? { rowId?: never } : { rowId: (row: TRow) => string };

/** What the list runs on, whichever way its rows are told apart. */
type ListParts<TRow extends object> = {
  columns: DataGridColumns<TRow>;
  /** What did not load, when the shared sentence is too little. */
  failed?: string;
  /** What is loading, when the shared "Loading..." is too little. */
  loading?: string;
  read: ListRead<TRow>;
  /**
   * What a row opens: its page, or its details in a dialog the page draws. A row whose page is
   * gone answers null. The dialog is given the row's id and reads what it shows itself, so a link
   * to a row opens it whether or not the list still holds it.
   */
  row?: { to: (row: TRow) => string | null; dialog?: never } | { dialog: (rowId: string, close: () => void) => ReactNode; to?: never };
  rowNoun: RowNoun;
  /** A search box over the list's text columns, by its name: "Find a contest or event". */
  search?: string;
  /**
   * The list's own test id, which names its parts: `-table`, `-row-<id>`, `-actions-<id>`,
   * `-search`, `-create`, `-loading`, `-error`, `-empty` and `-first-use` (nothing in it yet).
   */
  testId: string;
  /** Names what the list keeps in the link: its sort and filters, and `<urlKey>-row`. Two lists on one page take different ones. */
  urlKey?: string;
} & EmptyWords<TRow> & RowMenu<TRow>;

export type ListProps<TRow extends object> = ListParts<TRow> & RowKey<TRow>;

/** `Omit` that keeps each side of an either-or. */
type EachWithout<TProps, TKey extends PropertyKey> = TProps extends unknown ? Omit<TProps, TKey> : never;

type ListPageProps<TRow extends object> = ListProps<TRow> & {
  /** What the list is for making: its one Create button, last in the header. */
  create?: ListCreate;
  /** The page's header as data, as `Page` takes it, its other actions made with `actionOf`. The list has its own search. */
  header: EachWithout<PageFacts, "actions" | "search"> & { actions?: readonly ActionData[] };
};

/**
 * A page that is one list of things: its header, with Create in it, over a `DataGrid` the page
 * describes as data. It runs the read and draws it loading, failed (with Try again) and empty
 * inside the grid's card, so the header, the views, the search and the count line never move. A
 * list with nothing in any view yet says `firstUse` in place of them, naming the header's Create
 * and never repeating it. Where the views are different reads, the page asks `useListView` which one
 * is chosen and gives that view's `read`, `loading` and `failed`, and the read's `select` passes on
 * the API's `noneInAnyView`, since an empty view does not say the others are empty. A
 * row that opens a dialog is kept in the link (`?<urlKey>-row=<id>`): the link opens it again, and
 * Back closes it. Rows with no `id` say what tells them apart with `rowId`. The rows keep the API's order until the person sorts or filters them.
 *
 * Use it for: a page whose body is one list that can grow (a league's contests, the customers'
 * leagues).
 *
 * Do not use it for: a list among other sections (`ListSection`); a short list that is not
 * searched or sorted (`SectionCard` rows, or `SimpleTable`); a leaderboard, or rows under group
 * headings (`DataGrid`).
 */
export function ListPage<TRow extends object>({ create, header, ...list }: ListPageProps<TRow>) {
  const making = useListCreate(create, list.testId);
  return (
    <Page header={{ ...header, actions: [...making.actions, ...(header.actions ?? [])] }} testId={list.testId}>
      <List {...list} />
      {making.dialog}
    </Page>
  );
}

/** The one list behind `ListPage` and `ListSection`: a `DataGrid` given everything a list in this app always has. */
export function List<TRow extends object>(props: ListParts<TRow> & { rowId?: (row: TRow) => string }) {
  const idOf = rowIdOf(props);
  const { columns, empty, failed, firstUse, loading, read, row, rowActions, rowName, rowNoun, search, testId, urlKey = "grid", viewFilter, views } = props;
  const state = useReads(read);
  // The same read, counted as loading while it is read again: what a row's dialog waits on before it opens.
  const answers = frameAnswers(use(FrameReads), useReads(read, { waitsForLatest: true }));
  const opened = useRowInLink(`${urlKey}-row`);
  const { noneInAnyView, rows } = rowsIn(state, views);
  // Whether the grid left with the keyboard in one of its rows, until the first-use words that replace it take it.
  const isFocusOwed = useRef(false);
  const noteLeaving = useCallback((isFocusHeld: boolean) => { isFocusOwed.current = isFocusHeld; }, []);
  const takeFocus = useCallback(() => {
    const isOwed = isFocusOwed.current;
    isFocusOwed.current = false;
    return isOwed;
  }, []);
  const noMatch = displayString("page.shared.gridNoMatch", { rows: displayString(rowNoun, { count: 0 }) });
  return (
    <>
      {firstUse && noneInAnyView ? (
        <ReadStates size="tile" state={state} testId={testId}>
          {() => (
            <FirstUseWords takeFocus={takeFocus} testId={`${testId}-first-use`}>
              <EmptyState body={firstUse.body} testId={`${testId}-empty`} title={firstUse.title} />
            </FirstUseWords>
          )}
        </ReadStates>
      ) : <RowsLeaving value={noteLeaving}><DataGrid
        {...(row?.dialog ? { openRowDialog: (item: TRow) => opened.open(idOf(item)) } : { getRowLink: row?.to })}
        columns={columns}
        data={rows}
        emptyMessage={rows.length === 0 ? empty ?? noMatch : noMatch}
        filterTestIdPrefix={`${testId}-filter`}
        getRowId={idOf}
        rowActions={rowActions && ((item) => (
          <RowActionsMenu
            actions={rowActions(item)}
            label={displayString("page.shared.rowActionsFor", { name: rowName(item) })}
            testId={`${testId}-actions-${idOf(item)}`}
          />
        ))}
        rowNoun={rowNoun}
        rowTestId={(item) => `${testId}-row-${idOf(item)}`}
        search={search === undefined ? undefined : { label: search, testId: `${testId}-search` }}
        tableTestId={`${testId}-table`}
        urlKey={urlKey}
        viewFilter={viewFilter}
        views={views}
        waits={{ failed, loading, state, testId }}
      /></RowsLeaving>}
      {/* A form in the row's dialog starts from this list's answer once, so it is told whether that is the latest. */}
      {row?.dialog && opened.rowId !== null ? <FrameReads value={answers}>{row.dialog(opened.rowId, opened.close)}</FrameReads> : null}
    </>
  );
}

/** The first-use words, which take the keyboard when the grid they replace left with it in its last row. */
function FirstUseWords({ children, takeFocus, testId }: { children: ReactNode; takeFocus: () => boolean; testId: string }) {
  const wordsRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (takeFocus()) wordsRef.current?.focus();
  }, [takeFocus]);
  return <div className="rounded-lg focus-ring" data-testid={testId} ref={wordsRef} tabIndex={-1}>{children}</div>;
}

/** How the list tells its rows apart: by what it was given, else by `id`, which a row without `rowId` has (`RowKey`). */
function rowIdOf<TRow extends object>({ rowId }: { rowId?: (row: TRow) => string }): (row: TRow) => string {
  return rowId ?? ((row) => (row as { id: string }).id);
}

/**
 * The rows to draw, and whether no view has any. A list that holds every row knows by itself; one
 * whose views are different reads knows only what the API said, never from this view being empty.
 */
function rowsIn<TRow>(state: ReadsState<TRow[] | ViewRows<TRow>>, views: Pick<DataGridViews<TRow>, "shows"> | undefined): ViewRows<TRow> {
  if (state.status !== "ready") return { rows: NO_ROWS, noneInAnyView: false };
  if (!Array.isArray(state.data)) return state.data;
  const holdsEveryRow = views === undefined || views.shows !== undefined;
  return { rows: state.data, noneInAnyView: holdsEveryRow && state.data.length === 0 };
}

/** One array for every wait, so the grid does not see new rows each time it is drawn. */
const NO_ROWS: never[] = [];

/**
 * The row whose dialog is open, kept in the link. Opening one is a step Back returns from. Closing
 * takes that step back, so the next Back leaves the page; a row opened by its own link has no such
 * step, so closing takes it out of the link instead.
 */
function useRowInLink(param: string): { rowId: string | null; open: (rowId: string) => void; close: () => void } {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const rowId = searchParams.get(param);
  // A dialog may close late, after a write lands, when Back has closed it already: only the first counts.
  const openRowId = useRef(rowId);
  useEffect(() => { openRowId.current = rowId; }, [rowId]);
  const withRow = (next: string | null) => (current: URLSearchParams) => {
    const params = new URLSearchParams(current);
    if (next === null) params.delete(param);
    else params.set(param, next);
    return params;
  };
  return {
    rowId,
    open: (next) => setSearchParams(withRow(next), { state: { openedRow: param } }),
    close: () => {
      if (openRowId.current !== rowId) return;
      openRowId.current = null;
      if (isStepOf(location.state, param)) void navigate(-1);
      else setSearchParams(withRow(null), { replace: true });
    },
  };
}

function isStepOf(state: unknown, param: string): boolean {
  return typeof state === "object" && state !== null && "openedRow" in state && state.openedRow === param;
}
