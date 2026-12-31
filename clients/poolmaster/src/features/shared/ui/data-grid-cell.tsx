import { flexRender, type Cell } from "@tanstack/react-table";
import type { AnchorHTMLAttributes, ReactNode } from "react";
import { Link } from "react-router";
import type { SharedEnums } from "@poolmaster/contract/display-strings";
import { cn } from "./class-names";
import { isBlankValue, type DataGridPeek } from "./data-grid-filters";
import { DetailsPeek } from "./details-peek";
import { EnumBadge } from "./enum-badge";
import type { TonedEnum } from "./enum-tones";
import { MineMarker } from "./mine-marker";
import { Text } from "./text";

/** The row's own link, for the cell that carries it. */
type RowLink = { to: string } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href">;

/** A figure the API has not sent yet, such as an entry's place before anything is scored. */
const NO_FIGURE = "—";

/**
 * One cell's content: a `name`, `status` or `figure` column's drawn here from the row, any other's
 * as the column writes it. Each drawn one has the test id `<grid>-<column>-<row>`.
 */
export function DataGridCell<TData>({ cell, gridTestId = "data-grid", rowLink }: {
  cell: Cell<TData, unknown>;
  gridTestId?: string;
  /** Set on the row's first cell when the row opens a page. */
  rowLink?: RowLink;
}) {
  const { meta } = cell.column.columnDef;
  const row = cell.row.original;
  const testId = `${gridTestId}-${cell.column.id}-${cell.row.id}`;
  if (meta?.type?.kind === "name") {
    const { detail, isMine, peek, to } = meta.type;
    return (
      <NameCell
        detail={detail?.(row) ?? null}
        isMine={isMine?.(row) ?? false}
        isPinned={meta.pinned === "start"}
        link={to ? { to: to(row) } : rowLink}
        isRowLink={rowLink !== undefined}
        name={cell.getValue<string>()}
        peek={peek?.(row) ?? null}
        testId={testId}
      />
    );
  }
  const content = drawnContent(cell, testId);
  return rowLink ? (
    <Link {...rowLink} className={cn("inline-flex text-left hover:underline", rowLink.className)} data-row-link="">{content}</Link>
  ) : content;
}

function drawnContent<TData>(cell: Cell<TData, unknown>, testId: string): ReactNode {
  const { cell: column, meta } = cell.column.columnDef;
  if (meta?.type?.kind === "status") {
    const value = cell.getValue();
    return isBlankValue(value) ? null : <EnumBadge enum={meta.type.enumName} testId={testId} value={value as SharedEnums[TonedEnum]} />;
  }
  if (meta?.type?.kind === "figure") {
    return <Text data-testid={testId} size="inherit" weight="semibold">{meta.type.text(cell.row.original) ?? NO_FIGURE}</Text>;
  }
  return flexRender(column, cell.getContext());
}

/**
 * The name, its (i) and "Yours", with the line under them. Pinned, the cell has one width and the
 * name is cut short to keep its line with the (i), whole on hover and to a screen reader; "Yours"
 * drops under it on a phone.
 */
function NameCell({ detail, isMine, isPinned, isRowLink, link, name, peek, testId }: {
  detail: string | null;
  isMine: boolean;
  isPinned: boolean;
  isRowLink: boolean;
  link: RowLink | undefined;
  name: string;
  peek: DataGridPeek | null;
  testId: string;
}) {
  const title = isPinned ? name : undefined;
  return (
    <span className={cn("flex min-w-0 flex-col items-start gap-0.5", isPinned && "w-48 sm:w-72")}>
      <span
        className={cn(
          "flex min-w-0 max-w-full gap-1",
          isPinned ? "flex-col items-start sm:flex-row sm:items-center" : "flex-wrap items-center",
        )}
      >
        <span className="flex min-w-0 max-w-full items-center gap-x-1">
          <Text asChild size="inherit" truncate={isPinned} variant="strong">
            {link ? (
              <Link {...link} className={cn("text-left hover:underline", link.className)} data-row-link={isRowLink ? "" : undefined} data-testid={testId} title={title}>
                {name}
              </Link>
            ) : (
              <span data-testid={testId} title={title}>{name}</span>
            )}
          </Text>
          {peek ? <DetailsPeek {...peek} className="-my-2" /> : null}
        </span>
        {isMine ? <span className="flex-none"><MineMarker /></span> : null}
      </span>
      {detail ? <Text className="max-w-full" data-testid={`${testId}-detail`} title={isPinned ? detail : undefined} tone="muted" truncate={isPinned} variant="caption">{detail}</Text> : null}
    </span>
  );
}
