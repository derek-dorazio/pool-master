import { displayString } from "@poolmaster/contract/display-strings";
import type { QueryKey } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { DataGrid, type DataGridProps, type DataGridViews } from "./data-grid";
import type { DataGridColumns } from "./data-grid-filters";
import type { ListView, ListViews } from "./list-views";
import { CreateButton } from "./named-buttons";
import { Page, type PageFacts } from "./page";
import type { RowAction } from "./row-action";
import { RowActionsMenu } from "./row-actions-menu";
import type { RowNoun } from "./row-count-text";
import { SectionCard } from "./section-card";
import { ReadStates } from "./read-states";
import { EmptyState } from "./state";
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
      /** The row's "⋯" as data; none for a row with no quick action. One that saves is a `writingRow`. */
      rowActions: (row: TRow) => RowAction[];
      /** What the "⋯" says it is for: "Actions for Masters Pool". */
      rowName: (row: TRow) => string;
    };

type ListProps<TRow extends { id: string }> = {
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
   * `-search`, `-create`, `-loading`, `-error`, `-empty` (nothing in it yet).
   */
  testId: string;
  /** Names what the list keeps in the link: its sort and filters, and `<urlKey>-row`. Two lists on one page take different ones. */
  urlKey?: string;
} & EmptyWords<TRow> & RowMenu<TRow>;

/** The list's one Create button: to a page, or opening a form dialog. */
type ListCreate = { label: string; unavailable?: string } & (
  | { to: string; dialog?: never }
  | { dialog: (close: () => void) => ReactNode; to?: never }
);

/** `Omit` that keeps each side of an either-or. */
type EachWithout<TProps, TKey extends PropertyKey> = TProps extends unknown ? Omit<TProps, TKey> : never;

type ListPageProps<TRow extends { id: string }> = ListProps<TRow> & {
  /** What the list is for making: its one Create button, last in the header. */
  create?: ListCreate;
  /** The page's header as data, as `Page` takes it. The list has its own search. */
  header: EachWithout<PageFacts, "search">;
};

type ListSectionProps<TRow extends { id: string }> = ListProps<TRow> & {
  /** What the list is for making: its one Create button, in the title bar. */
  create?: ListCreate;
  /** The title's (i), for what is not on the list or why. */
  help?: ReactNode;
  title: string;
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
 * Back closes it. The rows keep the API's order until the person sorts or filters them.
 *
 * Use it for: a page whose body is one list that can grow (a league's contests, the customers'
 * leagues).
 *
 * Do not use it for: a list among other sections (`ListSection`); a short list that is not
 * searched or sorted (`SectionCard` rows, or `SimpleTable`); a leaderboard, or rows under group
 * headings (`DataGrid`).
 */
export function ListPage<TRow extends { id: string }>({ create, header, ...list }: ListPageProps<TRow>) {
  const making = useCreate(create, list.testId);
  return (
    <Page header={{ ...header, actions: making.button ? <>{header.actions}{making.button}</> : header.actions }} testId={list.testId}>
      <List {...list} />
      {making.dialog}
    </Page>
  );
}

/**
 * The same list as `ListPage`, as one section of a page: its title and Create in the title bar,
 * the grid under it. Two on one page take different `urlKey`s.
 *
 * Use it for: a list that can grow and stands beside other sections (a league's invites under its
 * join link).
 *
 * Do not use it for: a page that is the list (`ListPage`); a short list that is not searched or
 * sorted (`SectionCard` rows, or `SimpleTable`).
 */
export function ListSection<TRow extends { id: string }>({ create, help, title, ...list }: ListSectionProps<TRow>) {
  const making = useCreate(create, list.testId);
  return (
    <SectionCard bare help={help} testId={list.testId} title={title} trailing={making.button}>
      <List {...list} />
      {making.dialog}
    </SectionCard>
  );
}

function useCreate(create: ListCreate | undefined, testId: string): { button: ReactNode; dialog: ReactNode } {
  const [isOpen, setIsOpen] = useState(false);
  if (create === undefined) return { button: null, dialog: null };
  const { dialog, label, to, unavailable } = create;
  const look = { "data-testid": `${testId}-create`, label, size: "sm", unavailable } as const;
  if (to !== undefined) return { button: <CreateButton {...look} to={to} />, dialog: null };
  return {
    button: <CreateButton {...look} onClick={() => setIsOpen(true)} />,
    dialog: isOpen ? dialog(() => setIsOpen(false)) : null,
  };
}

/** The one list behind both: a `DataGrid` given everything a list in this app always has. */
function List<TRow extends { id: string }>(props: ListProps<TRow>) {
  const { columns, empty, failed, firstUse, loading, read, row, rowActions, rowName, rowNoun, search, testId, urlKey = "grid", viewFilter, views } = props;
  const state = useReads(read);
  const opened = useRowInLink(`${urlKey}-row`);
  const { noneInAnyView, rows } = rowsIn(state, views);
  const noMatch = displayString("page.shared.gridNoMatch", { rows: displayString(rowNoun, { count: 0 }) });
  return (
    <>
      {firstUse && noneInAnyView ? (
        <ReadStates size="tile" state={state} testId={testId}>
          {() => <EmptyState body={firstUse.body} testId={`${testId}-empty`} title={firstUse.title} />}
        </ReadStates>
      ) : <DataGrid
        {...(row?.dialog ? { openRowDialog: ({ id }: TRow) => opened.open(id) } : { getRowLink: row?.to })}
        columns={columns}
        data={rows}
        emptyMessage={rows.length === 0 ? empty ?? noMatch : noMatch}
        filterTestIdPrefix={`${testId}-filter`}
        getRowId={({ id }) => id}
        rowActions={rowActions && ((item) => (
          <RowActionsMenu
            actions={rowActions(item)}
            label={displayString("page.shared.rowActionsFor", { name: rowName(item) })}
            testId={`${testId}-actions-${item.id}`}
          />
        ))}
        rowNoun={rowNoun}
        rowTestId={({ id }) => `${testId}-row-${id}`}
        search={search === undefined ? undefined : { label: search, testId: `${testId}-search` }}
        tableTestId={`${testId}-table`}
        urlKey={urlKey}
        viewFilter={viewFilter}
        views={views}
        waits={{ failed, loading, state, testId }}
      />}
      {row?.dialog && opened.rowId !== null ? row.dialog(opened.rowId, opened.close) : null}
    </>
  );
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
