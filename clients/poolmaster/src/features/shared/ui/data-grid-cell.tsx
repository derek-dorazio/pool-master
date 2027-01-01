import type { SharedEnums } from "@poolmaster/contract/display-strings";
import { flexRender, type Cell } from "@tanstack/react-table";
import type { AnchorHTMLAttributes } from "react";
import { Link } from "react-router";
import { cn } from "./class-names";
import { asText, enumWords, type DataGridColumnType } from "./data-grid-filters";
import type { TonedEnum } from "./enum-tones";
import { FactValue, type DateRangeValue, type Fact } from "./fact-kinds";
import { NOTHING_YET } from "./format";
import { Text } from "./text";

/** The row's own link, for the cell that carries it. */
type RowLink = { to: string } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href">;

/** The fact a cell holds, by its column's kind; null for a kind the table writes as its plain value. */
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
    case "enum":
      return { kind: "text", text: enumWords(type, value) || NOTHING_YET };
    case "number":
      return null;
  }
}

/** The cell's fact, when its column names a kind and draws nothing of its own. */
function factOfCell<TData>(cell: Cell<TData, unknown>): Fact | null {
  const { cell: ownCell, meta } = cell.column.columnDef;
  return ownCell === undefined && meta?.type ? factOf(meta.type, cell.getValue(), cell.row.original) : null;
}

/** What a cell draws, wherever it stands: its own column, or under the name on a phone. */
function CellContent<TData>({ cell, testId }: { cell: Cell<TData, unknown>; testId: string }) {
  const fact = factOfCell(cell);
  return fact ? <FactValue fact={fact} testId={testId} /> : flexRender(cell.column.columnDef.cell, cell.getContext());
}

/** The column that folds under the name, drawn there on a phone in the name's own muted lines. */
function FoldedCell<TData>({ gridTestId, nameCell }: { gridTestId: string; nameCell: Cell<TData, unknown> }) {
  const folded = nameCell.row.getVisibleCells().find(({ column }) => column.columnDef.meta?.screen === "foldsUnderName");
  if (folded === undefined) return null;
  const testId = `${gridTestId}-${folded.column.id}-${folded.row.id}-folded`;
  return (
    <div className="mt-0.5 sm:hidden" data-screen="phone" data-testid={testId}>
      <Text as="div" variant="caption"><CellContent cell={folded} testId={`${testId}-value`} /></Text>
    </div>
  );
}

/**
 * One cell's content: the column's own drawing where it has one, else the fact its kind makes of
 * the row, drawn by `FactValue` with the test id `<grid>-<column>-<row>`. A row that opens a page
 * has its link on its first cell: on the name alone where that is a name, so the name's (i) and the
 * lines under it stay outside it.
 */
export function DataGridCell<TData>({ cell, gridTestId = "data-grid", rowLink }: {
  cell: Cell<TData, unknown>;
  gridTestId?: string;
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
        <FoldedCell gridTestId={gridTestId} nameCell={cell} />
      </div>
    );
  }
  const content = <CellContent cell={cell} testId={testId} />;
  return rowLink ? (
    <Link {...rowLink} className={cn("inline-flex text-left hover:underline", rowLink.className)} data-row-link="">{content}</Link>
  ) : content;
}
