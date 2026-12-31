import { displayString } from "@poolmaster/contract/display-strings";
import { Check, ChevronDown, Minus } from "lucide-react";
import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { cn } from "./class-names";
import { Icon } from "./icon";

/**
 * A small table that needs no search, sort or paging (those are `DataGrid`): a top five, a
 * preview of an upload, a plan comparison. It is built from parts so a table can have row
 * headers, several bodies or a first column that stays; the parts share the table's density.
 */
type Density = "default" | "compact";
type HeaderTone = "default" | "scoreboard" | "inverse" | "plain";
type Align = "left" | "center" | "right";
/** What the table sits on: the page, or a navy panel. */
type Surface = "default" | "inverse";
/** Whether the first column scrolls away with the rest or stays at the left edge. */
type FirstColumn = "scrolls" | "stays";

type TableStyle = { density: Density; firstColumn: FirstColumn; surface: Surface };

const TableContext = createContext<TableStyle>({ density: "default", firstColumn: "scrolls", surface: "default" });

const TEXT_SIZE: Record<Density, string> = {
  default: "text-xs sm:text-sm",
  compact: "text-sm",
};

const CELL_PADDING: Record<Density, string> = {
  /** In a card with no padding of its own: tight on a phone, so a few columns fit it. */
  default: "px-1 py-2 first:px-2 sm:px-2 sm:first:px-3",
  /** Inside a padded card: tighter, with the outer cells flush to the card's text. */
  compact: "px-1 py-1.5 first:pl-0 last:pr-0",
};

/** The left edge a folded group's label keeps in a table whose first column stays: the first cell's own padding. */
const LABEL_EDGE: Record<Density, string> = {
  default: "left-2 sm:left-3",
  compact: "left-0",
};

const HEADER_TONE: Record<HeaderTone, string> = {
  default: "bg-[var(--table-header-surface)] text-xs uppercase text-muted-foreground",
  /** A leaderboard's navy header with gold column names, as `DataGrid` draws it. */
  scoreboard: "bg-surface-inverse text-xs uppercase text-primary",
  /** On a navy panel: no fill of its own, and the panel's muted text. */
  inverse: "text-xs uppercase text-on-inverse-muted",
  /** Column names that are the content (plan names, a board's digits): the cells style them. */
  plain: "",
};

/**
 * A first column that stays needs a solid fill, or the cells passing under it would show through.
 * Each row says what that fill is, matching the row's own look, and the cell reads it.
 */
const STAYING_COLUMN = [
  "[&_tr>*:first-child]:sticky [&_tr>*:first-child]:left-0 [&_tr>*:first-child]:z-[1]",
  "[&_tr>*:first-child]:bg-[color:var(--first-cell)]",
];
/** The hairline on the staying column's right edge, drawn once something has passed under it; a label across the whole table has no such edge. */
const STAYING_COLUMN_EDGE = "[&_tr>*:first-child:not([colspan])]:shadow-[inset_-1px_0_0_var(--border)]";
const FIRST_CELL_ON: Record<Surface, string> = {
  default: "[--first-cell:var(--card)]",
  inverse: "[--first-cell:var(--surface-inverse)]",
};
const FIRST_CELL_IN_HEADER: Record<HeaderTone, string | null> = {
  default: "[--first-cell:color-mix(in_srgb,var(--tint-base)_4%,var(--card))]",
  scoreboard: "[--first-cell:var(--surface-inverse)]",
  inverse: null,
  plain: null,
};
const FIRST_CELL_HIGHLIGHTED: Record<Surface, string> = {
  default: "[--first-cell:color-mix(in_srgb,var(--primary)_10%,var(--card))]",
  inverse: "[--first-cell:color-mix(in_srgb,var(--primary)_10%,var(--surface-inverse))]",
};

const ALIGN: Record<Align, string> = {
  left: "text-left",
  center: "text-center",
  right: "text-right",
};

export type SimpleTableProps = ComponentProps<"table"> & {
  /** The table's name for a screen reader, which its scroll box takes too when it is a Tab stop. */
  "aria-label"?: string;
  /** The table's; its scroll box's is the same with `-scroll`. */
  "data-testid"?: string;
  /** `default` in a card with no padding, `compact` inside a padded one. It sets the text size too. */
  density?: Density;
  /**
   * `stays` keeps every row's first cell at the left edge while the other columns scroll under it:
   * for a comparison whose row names must stay readable on a phone. Too many columns even so is a
   * `DataGrid`. Not for a table whose first cell spans rows.
   */
  firstColumn?: FirstColumn;
  surface?: Surface;
};

/** Whether the table is wider than its box now, measured again whenever either changes size. */
function useOverflows() {
  const boxRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const box = boxRef.current;
    const table = tableRef.current;
    if (!box || !table) return;
    const measure = () => setOverflows(box.scrollWidth > box.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(table);
    return () => observer.disconnect();
  }, []);
  return { boxRef, overflows, tableRef };
}

/**
 * A table wider than its place scrolls sideways inside its own box, so a page never wraps it.
 * While it is wider, the box is a named Tab stop the arrow keys scroll: a browser makes a scroll
 * box one by itself only when nothing inside it takes focus, and a cell may hold a button.
 *
 * - Props that matter: built from `TableHead`, `TableBody`, `TableRow`, `TableHeaderCell` and
 *   `TableCell`; `density="compact"` inside a padded card, which sets the text size too;
 *   `surface="inverse"` on navy; `numeric` for figures; `aria-label` names the table, and its
 *   scroll box while it scrolls.
 *   - `firstColumn="stays"` holds every row's first cell at the left edge while the rest scroll.
 *   - `isHighlighted` on a `TableRow` marks the viewer's row; on a column's header cell and each
 *     of its body cells it tints the one column that is the reader's own or recommended, matched
 *     by its code, never its place.
 *   - `TableCheckCell` with `included` is a tick or a dash with its words for a screen reader.
 *     More than two values is a `StatusBadge` in a `TableCell`.
 *   - `note` is one short line under a cell's value ("You use 34"), shown when the API says so.
 *   - `TableGroupRow` heads a group and folds it with the `ExpandableRow` chevron; `summary` is a
 *     folded group's figure per column, a fact from the API.
 */
export function SimpleTable({ "aria-label": label, className, density = "default", firstColumn = "scrolls", surface = "default", "data-testid": testId, ...props }: SimpleTableProps) {
  const [isScrolled, setIsScrolled] = useState(false);
  const { boxRef, overflows, tableRef } = useOverflows();
  const style = useMemo(() => ({ density, firstColumn, surface }), [density, firstColumn, surface]);
  const stays = firstColumn === "stays";
  return (
    <TableContext.Provider value={style}>
      <div
        ref={boxRef}
        className="overflow-x-auto"
        {...(overflows ? { "aria-label": label ?? displayString("page.shared.simpleTableScrollBox"), role: "region", tabIndex: 0 } : {})}
        data-testid={testId ? `${testId}-scroll` : undefined}
        onScroll={stays ? (event) => setIsScrolled(event.currentTarget.scrollLeft > 0) : undefined}
      >
        <table
          ref={tableRef}
          aria-label={label}
          className={cn(
            "w-full text-left",
            TEXT_SIZE[density],
            stays ? [STAYING_COLUMN, FIRST_CELL_ON[surface]] : null,
            stays && isScrolled ? STAYING_COLUMN_EDGE : null,
            className,
          )}
          data-first-column={firstColumn}
          data-testid={testId}
          {...props}
        />
      </div>
    </TableContext.Provider>
  );
}

export type TableHeadProps = ComponentProps<"thead"> & {
  tone?: HeaderTone;
};

export function TableHead({ className, tone, ...props }: TableHeadProps) {
  const { firstColumn, surface } = useContext(TableContext);
  const headerTone = tone ?? (surface === "inverse" ? "inverse" : "default");
  return <thead className={cn(HEADER_TONE[headerTone], firstColumn === "stays" ? FIRST_CELL_IN_HEADER[headerTone] : null, className)} {...props} />;
}

export function TableBody(props: ComponentProps<"tbody">) {
  return <tbody {...props} />;
}

export type TableRowProps = ComponentProps<"tr"> & {
  /** The viewer's own row, or the one the page is about. */
  isHighlighted?: boolean;
};

/** A body row, ruled off from the one above. */
export function TableRow({ className, isHighlighted = false, ...props }: TableRowProps) {
  const { firstColumn, surface } = useContext(TableContext);
  return (
    <tr
      className={cn(
        "border-t",
        surface === "inverse" ? "border-inverse-border" : "border-border",
        isHighlighted ? "bg-primary/10" : null,
        isHighlighted && firstColumn === "stays" ? FIRST_CELL_HIGHLIGHTED[surface] : null,
        className,
      )}
      {...props}
    />
  );
}

type CellLayout = {
  align?: Align;
  /**
   * Tints the cell as part of the one column that is the reader's own or the one recommended: set
   * it on that column's header cell and on each of its body cells. One column to a table, which
   * no type can hold, so the page's own test does. Match the column by its code, never by its
   * place. To mark a row, use `TableRow`'s `isHighlighted`.
   */
  isHighlighted?: boolean;
  /** Figures that line up: even-width digits, set right. */
  numeric?: boolean;
};

function cellClassName(density: Density, { align, isHighlighted, numeric }: CellLayout, className?: string) {
  return cn(
    CELL_PADDING[density],
    ALIGN[align ?? (numeric ? "right" : "left")],
    numeric ? "tabular-nums" : null,
    isHighlighted ? "bg-primary/10" : null,
    className,
  );
}

export type TableHeaderCellProps = ComponentProps<"th"> & CellLayout;

/** A column heading, or a row heading with `scope="row"`. */
export function TableHeaderCell({ align, className, isHighlighted, numeric, scope = "col", ...props }: TableHeaderCellProps) {
  const { density } = useContext(TableContext);
  return (
    <th
      className={cellClassName(density, { align, isHighlighted, numeric }, cn("font-medium", className))}
      data-highlighted={isHighlighted || undefined}
      scope={scope}
      {...props}
    />
  );
}

/** One short line under a cell's value, such as "You use 12" under a limit. */
type CellNote = {
  text: string;
  testId?: string;
  /** `danger` when the reader is past a limit or has something to fix. */
  tone: "muted" | "danger";
};

function CellNoteLine({ text, testId, tone }: CellNote) {
  return (
    <span className={cn("block text-xs font-semibold", tone === "danger" ? "text-destructive" : "text-muted-foreground")} data-testid={testId}>
      {text}
    </span>
  );
}

export type TableCellProps = ComponentProps<"td"> & CellLayout & {
  /** One short line under the value, shown when the API says there is something to say. */
  note?: CellNote | null;
};

export function TableCell({ align, children, className, isHighlighted, note, numeric, ...props }: TableCellProps) {
  const { density } = useContext(TableContext);
  return (
    <td className={cellClassName(density, { align, isHighlighted, numeric }, className)} data-highlighted={isHighlighted || undefined} {...props}>
      {children}
      {note ? <CellNoteLine {...note} /> : null}
    </td>
  );
}

/**
 * A yes or no cell: a tick when the column has what the row names, a dash when it does not, each
 * with its words for a screen reader. A status with more than two values, or one that needs a
 * colour of its own, is a badge in a `TableCell`.
 */
export function TableCheckCell({ included, isHighlighted, note }: {
  included: boolean;
  isHighlighted?: boolean;
  note?: CellNote | null;
}) {
  return (
    <TableCell align="center" isHighlighted={isHighlighted} note={note}>
      <Icon className="mx-auto" icon={included ? Check : Minus} size={16} tone={included ? "primary" : "muted"} />
      <span className="sr-only">{included ? displayString("page.shared.tableCheckIncluded") : displayString("page.shared.tableCheckNotIncluded")}</span>
    </TableCell>
  );
}

/**
 * A row that heads a group of body rows: its label, in small capitals on the muted fill. With
 * `onToggle` the label is the button that folds the group, with the `ExpandableRow` chevron,
 * which turns while the group is open. While it is folded, `summary` shows one muted figure per
 * remaining column; without it the label spans `colSpan` columns.
 */
export function TableGroupRow({
  colSpan,
  isOpen = true,
  label,
  onToggle,
  summary,
  testId,
  toggleTestId,
}: {
  /** The table's columns, which the label spans when there is no `summary`. */
  colSpan?: number;
  isOpen?: boolean;
  label: string;
  onToggle?: () => void;
  /** A folded group's figures, one per column after the first, null for none: facts from the API, never totals the page works out. */
  summary?: readonly (string | null)[];
  testId?: string;
  toggleTestId?: string;
}) {
  const { density, firstColumn } = useContext(TableContext);
  // A label that spans the table is as wide as it, so its words are what stays, not its cell.
  const labelClassName = cn(firstColumn === "stays" ? ["sticky w-fit", LABEL_EDGE[density]] : null);
  return (
    <tr className={cn("border-t border-border bg-muted", firstColumn === "stays" ? "[--first-cell:var(--muted)]" : null)} data-testid={testId}>
      <th
        className={cellClassName(density, {}, "bg-muted text-xs font-semibold uppercase tracking-eyebrow text-muted-foreground")}
        colSpan={summary ? undefined : colSpan}
        scope="rowgroup"
      >
        {onToggle ? (
          <button
            aria-expanded={isOpen}
            className={cn("flex items-center gap-1 rounded-sm uppercase focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", labelClassName)}
            data-testid={toggleTestId}
            onClick={onToggle}
            type="button"
          >
            {label}
            <ChevronDown aria-hidden className={cn("size-4 flex-none transition-transform", isOpen ? "rotate-180" : undefined)} />
          </button>
        ) : <div className={labelClassName}>{label}</div>}
      </th>
      {summary?.map((figure, index) => (
        <TableCell align="center" className="text-xs font-semibold text-muted-foreground" key={index} numeric>{figure}</TableCell>
      ))}
    </tr>
  );
}
