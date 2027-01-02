import { displayString, type SharedEnums } from "@poolmaster/contract/display-strings";
import { flexRender, type Cell } from "@tanstack/react-table";
import type { AnchorHTMLAttributes } from "react";
import { Link, useLocation, useResolvedPath } from "react-router";
import { LinkButton } from "./button";
import { cn } from "./class-names";
import { asText, enumWords, type DataGridColumnType } from "./data-grid-filters";
import type { TonedEnum } from "./enum-tones";
import { FactValue, type DateRangeValue, type Fact } from "./fact-kinds";
import { NOTHING_YET } from "./format";
import { Text } from "./text";

/** The row's own link, for the cell that carries it. */
type RowLink = { to: string } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href">;

/** The fact a cell holds, by its column's kind; null for a count, which `CountCell` draws, and for a kind the table writes as its plain value. */
function factOf<TData>(type: DataGridColumnType<TData>, value: unknown, row: TData): Fact | null {
  switch (type.kind) {
    case "text":
      return { kind: "text", detail: type.detail?.(row), text: asText(value ?? "") };
    case "boolean":
      return { kind: "boolean", value: typeof value === "boolean" ? value : null };
    case "date":
    case "datetime":
      return { kind: type.kind, blank: type.blank, format: type.format, value: typeof value === "string" || value instanceof Date ? value : null };
    case "dateRange":
      return { kind: "dateRange", blank: type.blank, format: type.format, value: (value ?? null) as DateRangeValue | null };
    case "status":
      return { kind: "status", enumName: type.enumName, value: (value || null) as SharedEnums[TonedEnum] | null };
    case "figure":
      return { kind: "figure", text: type.text(row) };
    case "team":
      return { kind: "team", name: asText(value ?? "") || null, outcome: type.outcome?.(row), seed: type.seed?.(row) };
    case "name":
      return { kind: "name", detail: type.detail?.(row), isMine: type.isMine?.(row), name: asText(value ?? ""), peek: type.peek?.(row), to: type.to?.(row) };
    case "movement":
      return { kind: "movement", places: typeof value === "number" ? value : null };
    case "enum":
      return { kind: "text", text: enumWords(type, value) || NOTHING_YET };
    case "count":
    case "number":
      return null;
  }
}

/** The cell's fact, when its column names a kind and draws nothing of its own. */
function factOfCell<TData>(cell: Cell<TData, unknown>): Fact | null {
  const { cell: ownCell, meta } = cell.column.columnDef;
  return ownCell === undefined && meta?.type ? factOf(meta.type, cell.getValue(), cell.row.original) : null;
}

/** A count: a link to what it counts, or a muted dot for none. */
function CountCell({ count, testId, ...link }: { count: unknown; gridUrlKey: string; label: string; testId: string; to: string }) {
  if (typeof count === "number" && count > 0) return <CountLink {...link} count={count} testId={testId} />;
  return (
    <Text data-testid={testId} variant="meta">
      <span aria-hidden="true">·</span>
      <span className="sr-only">{displayString("page.shared.gridCountNone")}</span>
    </Text>
  );
}

/**
 * A count's link, filled while its address is the one shown. The grid's own sort and filters, which
 * it keeps in the same address, come along when it is followed and never decide which is chosen.
 */
function CountLink({ count, gridUrlKey, label, testId, to }: { count: number; gridUrlKey: string; label: string; testId: string; to: string }) {
  const shown = useLocation();
  const { pathname, search } = useResolvedPath(to);
  const query = new URLSearchParams(search);
  const shownQuery = new URLSearchParams(shown.search);
  const gridState = pathname === shown.pathname ? shownQuery.get(gridUrlKey) : null;
  if (gridState !== null) query.set(gridUrlKey, gridState);
  const isChosen = pathname === shown.pathname && sameQuery(query, shownQuery);
  return (
    // The count is small on every screen; on a phone its reach is 44px, past its own edges.
    <span className="relative inline-flex [&>a]:max-sm:after:absolute [&>a]:max-sm:after:-inset-2 [&>a]:max-sm:after:content-['']">
      <LinkButton aria-current={isChosen || undefined} aria-label={label} data-testid={testId} replace size="xs" to={{ pathname, search: query.toString() }} variant={isChosen ? "primary" : "count"}>
        {count}
      </LinkButton>
    </span>
  );
}

/** Whether two queries hold the same choices, in whatever order they are written. */
function sameQuery(left: URLSearchParams, right: URLSearchParams): boolean {
  const written = (query: URLSearchParams) => [...query].map((pair) => JSON.stringify(pair)).sort().join();
  return written(left) === written(right);
}

/** What a cell draws, wherever it stands: its own column, or under the name on a phone. */
function CellContent<TData>({ cell, gridUrlKey, testId }: { cell: Cell<TData, unknown>; gridUrlKey: string; testId: string }) {
  const type = cell.column.columnDef.meta?.type;
  if (type?.kind === "count") {
    const row = cell.row.original;
    return <CountCell count={cell.getValue()} gridUrlKey={gridUrlKey} label={type.label(row)} testId={testId} to={type.to(row)} />;
  }
  const fact = factOfCell(cell);
  return fact ? <FactValue fact={fact} testId={testId} /> : flexRender(cell.column.columnDef.cell, cell.getContext());
}

/** The column that folds under the name, drawn there on a phone in the name's own muted lines. */
function FoldedCell<TData>({ gridTestId, gridUrlKey, nameCell }: { gridTestId: string; gridUrlKey: string; nameCell: Cell<TData, unknown> }) {
  const folded = nameCell.row.getVisibleCells().find(({ column }) => column.columnDef.meta?.screen === "foldsUnderName");
  if (folded === undefined) return null;
  const testId = `${gridTestId}-${folded.column.id}-${folded.row.id}-folded`;
  return (
    <div className="mt-0.5 sm:hidden" data-screen="phone" data-testid={testId}>
      <Text as="div" variant="caption"><CellContent cell={folded} gridUrlKey={gridUrlKey} testId={`${testId}-value`} /></Text>
    </div>
  );
}

/**
 * One cell's content: the column's own drawing where it has one, else the fact its kind makes of
 * the row, drawn by `FactValue`, or a count's link, with the test id `<grid>-<column>-<row>`. A row that opens a page
 * has its link on its first cell: on the name alone where that is a name, so the name's (i) and the
 * lines under it stay outside it.
 */
export function DataGridCell<TData>({ cell, gridTestId = "data-grid", gridUrlKey, rowLink }: {
  cell: Cell<TData, unknown>;
  gridTestId?: string;
  /** The address parameter the grid keeps its sort and filters in. */
  gridUrlKey: string;
  /** Set on the row's first cell when the row opens a page. */
  rowLink?: RowLink;
}) {
  const fact = factOfCell(cell);
  const testId = `${gridTestId}-${cell.column.id}-${cell.row.id}`;
  if (fact?.kind === "name") {
    const isPinned = cell.column.columnDef.meta?.pinned === "start";
    const { to = fact.to, ...linkProps } = rowLink ?? {};
    return (
      // Pinned, the cell keeps one width, so the columns scrolling under it start at one place.
      <div className={isPinned ? "w-48 sm:w-72" : undefined}>
        <FactValue fact={{ ...fact, to }} isOneLine={isPinned} linkProps={rowLink && { ...linkProps, "data-row-link": "" }} testId={testId} />
        <FoldedCell gridTestId={gridTestId} gridUrlKey={gridUrlKey} nameCell={cell} />
      </div>
    );
  }
  const content = <CellContent cell={cell} gridUrlKey={gridUrlKey} testId={testId} />;
  return rowLink ? (
    <Link {...rowLink} className={cn("inline-flex rounded-sm text-left hover:underline focus-ring", rowLink.className)} data-row-link="">{content}</Link>
  ) : content;
}
