import { displayString, enumLabel, type SharedEnums } from '@poolmaster/contract/display-strings';
import {
  filterFns,
  getSortedRowModel,
  type Column,
  type FilterFn,
  type Row,
  type RowModel,
  type SortingFn,
  type Table,
  type TableOptions,
} from "@tanstack/react-table";
import type { TonedEnum } from "./enum-tones";
import type { DateRangeValue, DetailFact, FactPeek } from "./fact-kinds";
import { compareByEnumOrder, explicitOrderValues, type EnumOrder, type PickOutcome } from "@poolmaster/contract";
import {
  describeSpan,
  resolveSpan,
  type CalendarPeriod,
  type DateDirection,
  type DateSpan,
} from "./data-grid-date-spans";
import {
  isDateOnly,
  startOfZonedDay,
  type DateDisplayFormat,
  type DisplayPreferences,
} from "./date-time-format";

/**
 * The column types a DataGrid knows and the filters each holds (rules/ux-rules.md §12 rule 7).
 * A column declares its type in `meta.type`; the grid then supplies the filter popup, the match,
 * the sort and, for numbers and dates, the cell's look. TanStack Table holds the state and runs
 * its own sorting and filter functions where one fits.
 */

/** One value an enumerated column can hold, and the words its filter shows for it. */
export type DataGridOption = { value: string; label: string };

/**
 * A column whose values come from a fixed set, such as a sport, a kind or a status: its filter
 * lists one checkbox per value. Its values sort in the order the set gives.
 */
export type DataGridColumnOptions = {
  /**
   * The shared enum's own order (`<Name>Order` from `@poolmaster/contract`, #1841): an
   * explicit order lists every value in its place and sorts by it; an alphabetical one sorts
   * by `label`. Preferred over `values` for a column holding a shared enum.
   */
  order?: EnumOrder<string>;
  /**
   * Every value the column can hold, in their natural order (the filter's list and the column's
   * sort follow it). Omitted, the values found in the rows, A to Z by their words.
   */
  values?: readonly DataGridOption[];
  /** The words for each value, when `values` does not give them; omitted, the value itself. */
  label?(value: string): string;
  /** The values ticked when the grid opens, such as a Status that starts on On; omitted, no filter. */
  initial?: readonly string[];
  /**
   * The cell holds a list of values (an Issues cell holding several types): the filter offers
   * Match any or Match all, and "(None)" for a cell holding none.
   */
  manyPerCell?: boolean;
};

/** A date column's direction (required: it decides the quick list) and how its cells write dates. */
export type DataGridDates = {
  /** Which way the values lie: `past` (Last run), `future` (Expires) or `both` (Starts). */
  direction: DateDirection;
  /** Month as a word, "Mar 05, 2027" (the default), or as a number, "03/05/2027". */
  format?: DateDisplayFormat;
  /** The words a blank cell shows, such as "Never" for an invite that does not expire; omitted, nothing. */
  blank?: string;
  /** The span the column's filter starts on, such as Activity's Started over the past day; omitted, no filter. */
  initial?: DateSpan;
};

/**
 * What a column's value is, which decides how it filters and sorts.
 * - `text`: Contains or Starts with, ignoring case; sorts A to Z.
 * - `enum`: a checkbox per value (`DataGridColumnOptions`); sorts in the declared order. The cell
 *   shows the same words the filter lists, as plain text, and a dash while it holds none. An enum
 *   that has a badge is a `status`.
 * - `boolean`: Yes and No, and (Blank) when `nullable`; sorts Yes first.
 * - `number`: Between, Equals, Not equal, Is blank, Is not blank; sorts by size, right-aligned.
 * - `date`, `datetime`: a span (Past 2 hours, Previous month, a typed or picked range); sorts by
 *   the instant. The value is the stored date, never a formatted one: the grid writes the cell.
 * - `dateRange`: `{ start, end }`, matched by Overlaps, Starts within or Ends within; sorts by
 *   start, then end.
 */
export type DataGridValueType =
  | { kind: "text" }
  | ({ kind: "enum" } & DataGridColumnOptions)
  | { kind: "boolean"; nullable?: boolean }
  | { kind: "number" }
  | ({ kind: "date" | "datetime" | "dateRange" } & DataGridDates);

/**
 * Plain words, sorted and filtered as `text`, with an optional line under them: one supporting fact,
 * such as when the event named in the cell starts. The search finds the row by a detail that is text.
 *
 * Do not use it for: the thing the row is about (`name`); a second fact people sort or filter by,
 * which is a column of its own.
 */
type DataGridTextType<Row> = { kind: "text"; detail?: (row: Row) => DetailFact | null };

/**
 * The thing the row is about: an entry, a member, a contest, a team. The column's value is its
 * name, which the grid draws in strong text and sorts and filters as `text`. In a column pinned at
 * the start the name keeps to one line, whole on hover; elsewhere it wraps.
 *
 * Do not use it for: a second link in the row (`rowActions`); two or more facts under the name
 * (columns of their own with `screen`, or `detailRows`).
 */
type DataGridNameType<Row> = {
  kind: "name";
  /**
   * The page the name links to: the row's one link. A grid with `getRowLink` already links its
   * rows, on their first cell whichever column that is, so its name column gives none.
   */
  to?: (row: Row) => string;
  /**
   * One supporting fact that belongs to the name, in a muted line under it, such as a team under
   * its entry. The search finds the row by one that is text. What a phone shows of another column is
   * that column's `screen: "foldsUnderName"`, never repeated here.
   */
  detail?: (row: Row) => DetailFact | null;
  /** Whether the row is the viewer's own, marked "Yours": an id compared with one the page read, never a name. */
  isMine?: (row: Row) => boolean;
  /** The (i) after the name, or null for a row with nothing to say. */
  peek?: (row: Row) => FactPeek | null;
  /** Words the search also finds the row by, though the name cell does not show them, such as the team behind an entry's (i). */
  alsoFoundBy?: (row: Row) => string | null;
};

/**
 * A status the API sent. The column's value is the enum's value; the grid draws its `EnumBadge`,
 * and filters and sorts it as an `enum` in the enum's own words.
 *
 * Do not use it for: a yes or no (`boolean`).
 */
type DataGridStatusType = { kind: "status"; enumName: TonedEnum } & Pick<DataGridColumnOptions, "initial" | "order">;

/**
 * A place, points or total whose shown text the API sends ("T2", "+3"). The column's value stays
 * the number behind it, so it sorts and filters as a `number`; the grid draws the text,
 * right-aligned in even-width figures, and a dash while there is none.
 *
 * Do not use it for: a count or an amount the API sends as a number alone (`number`).
 */
type DataGridFigureType<Row> = { kind: "figure"; text: (row: Row) => string | null };

/**
 * A count that opens what it counts, such as how many contests a team finished 1st in: the
 * column's value is the API's number, which sorts and filters as a `number`. Above 0 it is a link
 * to `to`, which replaces the address, and it is filled while that is the address shown, which the
 * grid works out itself; pressed then, it stays as it is. At 0 it opens nothing and draws a muted
 * dot, read as "None". The list it narrows says in words what it is narrowed to.
 *
 * Only its own grid's sort and filters are set aside when the address is compared, so the page
 * keeps no other grid's in its address: the list a count narrows is rows (`SectionRow`). A page that
 * needs a second grid raises it.
 *
 * Do not use it for: a count whose names answer "who?" (`CountPeek`); a count that opens nothing
 * (`number`); the first column of a grid whose rows link (`getRowLink`), which carries the row's link.
 */
type DataGridCountType<Row> = {
  kind: "count";
  /** The page's address (`pathTo`) with the query that narrows it to what is counted. */
  to: (row: Row) => string;
  /** What a screen reader hears in place of the bare number: "Show the contests Aces finished 1st in". */
  label: (row: Row) => string;
};

/**
 * A team the row picked or holds in a bracket (its champion, a region's winner), with how that pick
 * stands. The column's value is the team's name, which sorts and filters as `text`; the grid draws
 * the read-only `TeamLine`: the seed, the name, then a green tick once the pick is right or a red
 * cross with the name struck through once it is wrong. A dash for a row with no team.
 *
 * Do not use it for: the team the row is about (`name`); a pick that is not a team (`figure`,
 * `boolean`); the entry's own status (`status`); choosing a team, which is never done in a grid.
 */
type DataGridTeamType<Row> = {
  kind: "team";
  /** The team's seed; none in a league without seeds. */
  seed?: (row: Row) => number | null;
  /** The pick's outcome as the API sent it. The grid turns it into the mark, so a column never does. */
  outcome?: (row: Row) => PickOutcome | null;
};

/**
 * How far the row moved among the places, such as a team's movement in a cup. The column's value is
 * the API's number (above 0 up, below 0 down, 0 no change, null none yet), drawn as its mark with
 * the words a screen reader hears. It neither sorts, filters nor is searched.
 *
 * Do not use it for: a place or a total (`figure`); a change people sort by, which the grid does not
 * offer here.
 */
type DataGridMovementType = { kind: "movement" };

/**
 * What a column holds, by name: the grid draws, sorts and filters it, so a column list draws
 * nothing. A column with no type (row actions, an editable input) neither sorts nor filters. A
 * cell none of these can draw is a new kind here, never a `cell` on a page.
 */
export type DataGridColumnType<Row = never> =
  | Exclude<DataGridValueType, { kind: "text" }>
  | DataGridTextType<Row>
  | DataGridNameType<Row>
  | DataGridStatusType
  | DataGridFigureType<Row>
  | DataGridCountType<Row>
  | DataGridTeamType<Row>
  | DataGridMovementType;

/** The value "(None)" and "(Blank)" stand for: a cell holding no value. */
export const NO_VALUE = "\u0000none";

export type EnumMatch = "any" | "all";
export type TextMatch = "contains" | "startsWith";
export type NumberMatch = "between" | "equals" | "notEqual" | "blank" | "notBlank";
export type DateRangeMatch = "overlaps" | "startsWithin" | "endsWithin";

/** An enumerated or yes/no column's filter: the ticked values, never empty. */
export type EnumFilter = { kind: "enum"; values: readonly string[]; match: EnumMatch };
/** A text column's filter: rows whose value contains, or starts with, the term, ignoring case. */
export type TextFilter = { kind: "text"; term: string; match: TextMatch };
/**
 * A number column's filter. Between takes either bound or both (only From is "at least", only
 * To "at most"); Equals and Not equal take `from`; the blank tests take neither.
 */
export type NumberFilter = { kind: "number"; match: NumberMatch; from: number | null; to: number | null };
/**
 * A date column's filter: the span as chosen, and the instants it covered when applied, so a
 * relative span keeps its name. `timeZone` places a calendar date ("2027-03-05") on the timeline.
 */
export type DateFilter = {
  kind: "date";
  span: DateSpan;
  from: number | null;
  to: number | null;
  timeZone: string;
  /** dateRange columns only: how a row's range must meet the span. */
  match: DateRangeMatch;
};
export type DataGridFilter = EnumFilter | TextFilter | NumberFilter | DateFilter;

/** What a column filters and sorts as: a name or a team as text, a status as its enum, a figure or a count as its number. */
function valueTypeOf<Row>(type: Exclude<DataGridColumnType<Row>, DataGridMovementType>): DataGridValueType {
  switch (type.kind) {
    case "text":
    case "name":
    case "team":
      return { kind: "text" };
    case "status": {
      const { enumName, initial, order } = type;
      return { kind: "enum", initial, label: (value) => enumLabel(enumName, value as SharedEnums[TonedEnum]), order };
    }
    case "figure":
    case "count":
      return { kind: "number" };
    case "enum":
    case "boolean":
    case "number":
    case "date":
    case "datetime":
    case "dateRange":
      return type;
  }
}

export function columnTypeOf<TData>(column: Column<TData>): DataGridValueType | undefined {
  const type = column.columnDef.meta?.type;
  return type && type.kind !== "movement" ? valueTypeOf(type) : undefined;
}

export function asText(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : JSON.stringify(value);
}

/** True for a cell holding nothing: no value, null, "", an empty list, or a range with neither end. */
export function isBlankValue(value: unknown): boolean {
  if (value === null || value === undefined || value === "") return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object" && !(value instanceof Date)) {
    return Object.values(value).every((part) => part === null || part === undefined || part === "");
  }
  return false;
}

function cellValues(value: unknown): string[] {
  if (isBlankValue(value)) {
    return [];
  }
  return Array.isArray(value) ? value.map(asText) : [asText(value)];
}

/** The first and last instant a stored date covers: its instant, or a calendar date's whole day. */
function instantsOf(value: unknown, timeZone: string): { first: number; last: number } | null {
  if (isDateOnly(value)) {
    const [year, month, day] = value.split("-").map(Number);
    return { first: startOfZonedDay(year, month, day, timeZone), last: startOfZonedDay(year, month, day + 1, timeZone) - 1 };
  }
  const instant = value instanceof Date ? value.getTime() : typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isNaN(instant) ? null : { first: instant, last: instant };
}

function within(instants: { first: number; last: number } | null, filter: DateFilter): boolean {
  return (
    instants !== null &&
    (filter.from === null || instants.last >= filter.from) &&
    (filter.to === null || instants.first <= filter.to)
  );
}

/** The calendar periods that end at now, as their names say. */
const TO_DATE_PERIODS: ReadonlySet<CalendarPeriod> = new Set(["weekToDate", "monthToDate", "yearToDate"]);

/**
 * A span reaching back from now ("Past 1 day", "Week to date") ends at now, not at when it was
 * applied, so a row that arrives later, such as a job just queued on a grid that reads again,
 * still shows; a value after now, such as an event yet to start, still does not.
 */
export function isSpanToNow(span: DateSpan): boolean {
  return span.kind === "calendar" ? TO_DATE_PERIODS.has(span.period) : span.kind === "relative" && span.toward === "past";
}

function matchesDate(value: unknown, dateFilter: DateFilter): boolean {
  if (isBlankValue(value)) {
    return false;
  }
  const filter = isSpanToNow(dateFilter.span) ? { ...dateFilter, to: Math.max(dateFilter.to ?? 0, Date.now()) } : dateFilter;
  if (typeof value !== "object" || value instanceof Date) {
    return within(instantsOf(value, filter.timeZone), filter);
  }
  const { start, end } = value as DateRangeValue;
  const first = start === null ? null : instantsOf(start, filter.timeZone);
  const last = end === null ? null : instantsOf(end, filter.timeZone);
  if (filter.match === "startsWithin") return within(first, filter);
  if (filter.match === "endsWithin") return within(last, filter);
  // Overlaps: an open end reaches as far as it needs to.
  return (
    (filter.to === null || first === null || first.first <= filter.to) &&
    (filter.from === null || last === null || last.last >= filter.from)
  );
}

function matchesNumber(value: unknown, filter: NumberFilter): boolean {
  const blank = typeof value !== "number" || Number.isNaN(value);
  if (filter.match === "blank") return blank;
  if (filter.match === "notBlank") return !blank;
  if (blank) return false;
  if (filter.match === "equals") return value === filter.from;
  if (filter.match === "notEqual") return value !== filter.from;
  return value >= (filter.from ?? -Infinity) && value <= (filter.to ?? Infinity);
}

/**
 * Whether a row passes a column's filter. Text uses TanStack's own `includesString` for
 * Contains. An enum matches exactly: TanStack's `arrIncludesSome` would match a part of a word
 * ("COMPLETED" inside "COMPLETED WITH WARNINGS") and reads an empty list as no filter.
 */
export function matchesFilter<TData>(row: Row<TData>, columnId: string, filter: DataGridFilter): boolean {
  const value = row.getValue(columnId);
  switch (filter.kind) {
    case "text":
      return filter.match === "startsWith"
        ? !isBlankValue(value) && foldedForSearch(asText(value)).startsWith(foldedForSearch(filter.term))
        : filterFns.includesString(row, columnId, filter.term, () => undefined);
    case "number":
      return matchesNumber(value, filter);
    case "date":
      return matchesDate(value, filter);
    case "enum": {
      const values = cellValues(value);
      const holds = (ticked: string) => (ticked === NO_VALUE ? values.length === 0 : values.includes(ticked));
      return filter.match === "all" ? filter.values.every(holds) : filter.values.some(holds);
    }
  }
}

const YES_NO: DataGridOption[] = [
  { value: "true", label: "Yes" },
  { value: "false", label: "No" },
];

/** The values a list filter offers: an enum's declared ones, else those in the rows; Yes and No for a yes/no column. */
export function columnOptions<TData>(table: Table<TData>, column: Column<TData>): readonly DataGridOption[] {
  const type = columnTypeOf(column);
  if (type?.kind === "boolean") {
    return type.nullable ? [...YES_NO, { value: NO_VALUE, label: displayString('page.shared.filterBlankOption') }] : YES_NO;
  }
  const options = type?.kind === "enum" ? type : undefined;
  const declared = options?.values ?? orderOptions(options) ?? foundOptions(table, column, labelOf(options));
  return options?.manyPerCell ? [...declared, { value: NO_VALUE, label: displayString('page.shared.filterNoneOption') }] : declared;
}

/** The column's words for a value, or the value itself. */
function labelOf(options: DataGridColumnOptions | undefined): (value: string) => string {
  return (value) => options?.label?.(value) ?? value;
}

/** What an enum cell says: the words its filter lists for each value it holds, or nothing while it holds none. */
export function enumWords(options: DataGridColumnOptions, value: unknown): string {
  const label = labelOf(options);
  return cellValues(value).map((each) => options.values?.find((option) => option.value === each)?.label ?? label(each)).join(", ");
}

/** An explicit enum order's values, first to last, in their words; null for none or an alphabetical order. */
function orderOptions(options: DataGridColumnOptions | undefined): DataGridOption[] | null {
  if (options?.order?.kind !== "explicit") {
    return null;
  }
  const label = labelOf(options);
  return explicitOrderValues(options.order).map((value) => ({ value, label: label(value) }));
}

function foundOptions<TData>(table: Table<TData>, column: Column<TData>, label = (value: string) => value): DataGridOption[] {
  const found = new Set(table.getCoreRowModel().rows.flatMap((row) => cellValues(row.getValue(column.id))));
  return [...found]
    .map((value) => ({ value, label: label(value) }))
    .sort((left, right) => left.label.localeCompare(right.label));
}

// TanStack's built-in sorts where one fits: `text` for words, `basic` for numbers and yes/no
// (inverted, so Yes comes first), `datetime` for stored dates, which compare as written. A date
// or datetime accessor must return the API's ISO UTC string (ending in Z), or a date-only
// YYYY-MM-DD: those sort correctly as text, while another offset or a Date object would not.
const BUILT_IN_SORT: Partial<Record<DataGridValueType["kind"], "text" | "basic" | "datetime">> = {
  text: "text",
  number: "basic",
  boolean: "basic",
  date: "datetime",
  datetime: "datetime",
};

/**
 * A grid's columns, as TanStack's own table takes them: each column holds a value of its own
 * type, so the list names none.
 */
export type DataGridColumns<TData> = TableOptions<TData>["columns"];

/**
 * The grid's columns, each typed one sorting and filtering as its type says, and each untyped
 * one doing neither. A column naming its own filter or sort keeps it.
 */
export function withGridFilters<TData>(
  columns: DataGridColumns<TData>,
): DataGridColumns<TData> {
  return columns.map((column) => {
    const declared = column.meta?.type;
    if (declared === undefined) {
      return { enableSorting: false, enableColumnFilter: false, ...column };
    }
    if (declared.kind === "movement") {
      // Named even when the column gives none, as below; it offers nothing a column could switch back on.
      return { ...column, cell: column.cell, enableSorting: false, enableColumnFilter: false, enableGlobalFilter: false };
    }
    const type = valueTypeOf(declared);
    return {
      ...column,
      // Named even when the column gives none, so the table adds no drawing of its own and `DataGridCell` draws the kind.
      ...(declared.kind === "number" ? {} : { cell: column.cell }),
      filterFn: column.filterFn ?? (declared.kind === "name" || declared.kind === "text" ? wordsFilter(declared) : matchesFilter),
      sortingFn: column.sortingFn ?? sortingFnFor<TData>(type),
      ...(type.kind === "boolean" && column.invertSorting === undefined ? { invertSorting: true } : {}),
    };
  });
}

/** A kind whose cell may show more words than the column's value. */
type WordedType<TData> = DataGridNameType<TData> | DataGridTextType<TData>;

/** Everything a search finds a cell by: its value, the words of the line under it and any a name adds. */
function wordsOf<TData>(type: WordedType<TData>, value: unknown, row: TData): string {
  const detail = type.detail?.(row);
  return [asText(value ?? ""), detail?.kind === "text" ? detail.text : null, type.kind === "name" ? type.alsoFoundBy?.(row) : null].filter(Boolean).join(" ");
}

/**
 * The one rule for whether words hold what a person typed to find them: case, accents and the
 * spaces at the ends of what was typed are ignored ("aberg" finds "Ludvig Åberg"). A grid's search
 * and its Contains filter use it, and so does a pick list's name search.
 */
export function hasTypedText(words: string, typed: string): boolean {
  return foldedForSearch(words).includes(foldedForSearch(typed.trim()));
}

/** Letters that are not a plain letter with a mark, and the apostrophe a phone types, as what a person types for them. */
const TYPED_AS: Readonly<Record<string, string>> = { "ø": "o", "ł": "l", "đ": "d", "æ": "ae", "œ": "oe", "ß": "ss", "’": "'", "‘": "'" };

/** Lower case, with each accented letter as its plain letter. */
function foldedForSearch(text: string): string {
  return text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[øłđæœß’‘]/g, (letter) => TYPED_AS[letter] ?? letter);
}

/** A name or text column's filter: Contains looks through all its words, Starts with at its value alone. */
function wordsFilter<TData>(type: WordedType<TData>) {
  return (row: Row<TData>, columnId: string, filter: DataGridFilter) =>
    filter.kind === "text" && filter.match === "contains"
      ? hasTypedText(wordsOf(type, row.getValue(columnId), row.original), filter.term)
      : matchesFilter(row, columnId, filter);
}

/** A column's id as the table gives it: its own, else its accessor key's, else its text header. */
function columnIdOf<TData>(column: DataGridColumns<TData>[number]): string | undefined {
  if (column.id !== undefined) return column.id;
  if ("accessorKey" in column) return String(column.accessorKey).replaceAll(".", "_");
  return typeof column.header === "string" ? column.header : undefined;
}

/**
 * Refuses, while developing, a column list that asks the grid for two things at once: a drawing of
 * its own on a kind the grid draws, a name that links in a grid whose rows already do, a count on
 * the cell that carries the row's link, or more folded under a name than it holds.
 */
export function refuseColumns<TData>(columns: DataGridColumns<TData>, { rowsHaveLinks }: { rowsHaveLinks: boolean }): void {
  if (!import.meta.env.DEV) return;
  const folded = columns.filter((column) => column.meta?.screen === "foldsUnderName").map((column) => columnIdOf(column) ?? "");
  if (folded.length > 1) {
    throw new Error(`One column folds under the name on a phone, and these all ask to: ${folded.join(", ")}.`);
  }
  if (folded.length === 1 && !columns.some((column) => column.meta?.type?.kind === "name")) {
    throw new Error(`"${folded[0]}" folds under the name on a phone, and the grid has no name column.`);
  }
  const first = columns.at(0);
  if (rowsHaveLinks && first?.meta?.type?.kind === "count") {
    throw new Error(`The rows link from their first cell (getRowLink), so the count column "${columnIdOf(first) ?? ""}" is not the first.`);
  }
  for (const column of columns) {
    const type = column.meta?.type;
    if (type?.kind !== "name" && type?.kind !== "status" && type?.kind !== "figure" && type?.kind !== "count" && type?.kind !== "team" && type?.kind !== "movement") continue;
    if (column.cell !== undefined) {
      throw new Error(`The grid draws a "${type.kind}" column, so "${columnIdOf(column) ?? ""}" gives no cell of its own.`);
    }
    if (type.kind === "name" && type.to && rowsHaveLinks) {
      throw new Error(`The rows already link (getRowLink), so the name column "${columnIdOf(column) ?? ""}" gives no \`to\`.`);
    }
  }
}

/** The search box's match, one column at a time: a name or a text by all its words, any other column by its value. */
export function searchFn<TData>(columns: DataGridColumns<TData>): FilterFn<TData> {
  const worded = new Map(columns.flatMap((column) => {
    const type = column.meta?.type;
    return type?.kind === "name" || type?.kind === "text" ? [[columnIdOf(column), type] as const] : [];
  }));
  return (row, columnId, term: string, addMeta) => {
    const type = worded.get(columnId);
    return type ? hasTypedText(wordsOf(type, row.getValue(columnId), row.original), term) : filterFns.includesString(row, columnId, term, addMeta);
  };
}

/** The cell look a column type sets: numbers right-aligned, numbers and dates in even-width figures on one line. */
export function columnTypeClassName(type: DataGridValueType | undefined): string | undefined {
  if (type?.kind === "number") return "text-right tabular-nums";
  if (type?.kind === "date" || type?.kind === "datetime" || type?.kind === "dateRange") return "whitespace-nowrap tabular-nums";
  return undefined;
}

function sortingFnFor<TData>(type: DataGridValueType): SortingFn<TData> | "text" | "basic" | "datetime" | "auto" {
  if (type.kind === "enum") {
    if (type.values) return byDeclaredOrder<TData>(type.values);
    return type.order ? byEnumOrder<TData>(type.order, labelOf(type)) : "text";
  }
  if (type.kind === "dateRange") return byStartThenEnd;
  return BUILT_IN_SORT[type.kind] ?? "auto";
}

/** Sorts an enumerated column by where each value sits in its declared set; one not in it sorts last. */
function byDeclaredOrder<TData>(values: readonly DataGridOption[]): SortingFn<TData> {
  const rank = new Map(values.map((option, index) => [option.value, index]));
  const rankOf = (value: unknown) => {
    const first = cellValues(value).at(0);
    return first === undefined ? values.length : (rank.get(first) ?? values.length);
  };
  return (left, right, columnId) => rankOf(left.getValue(columnId)) - rankOf(right.getValue(columnId));
}

/** Sorts a shared enum's column by the enum's declared order (#1841); a value outside it sorts last. */
function byEnumOrder<TData>(order: EnumOrder<string>, label: (value: string) => string = (value) => value): SortingFn<TData> {
  const compare = compareByEnumOrder(order, label);
  const known = (value: string) => order.kind === "alphabetical" || value in order.orderIndex;
  return (left, right, columnId) => {
    const [a, b] = [cellValues(left.getValue(columnId)).at(0), cellValues(right.getValue(columnId)).at(0)];
    if (a === undefined || b === undefined || !known(a) || !known(b)) {
      return Number(a === undefined || !known(a)) - Number(b === undefined || !known(b));
    }
    return compare(a, b);
  };
}

/** A dateRange column sorts by start, then by end; a missing end sorts after any date. */
function byStartThenEnd<TData>(left: Row<TData>, right: Row<TData>, columnId: string): number {
  const a = left.getValue<DateRangeValue | null>(columnId);
  const b = right.getValue<DateRangeValue | null>(columnId);
  const compare = (x: string | null | undefined, y: string | null | undefined) =>
    x === y ? 0 : x === null || x === undefined ? 1 : y === null || y === undefined ? -1 : x < y ? -1 : 1;
  return compare(a?.start, b?.start) || compare(a?.end, b?.end);
}

/**
 * TanStack's sorted rows, with the rows whose sorted cell is blank (nothing, null, "", an empty
 * list or a range with neither end) moved to the end in the data's order, whichever way the
 * column sorts. TanStack's own `sortUndefined: "last"` only knows `undefined`: its sorts read
 * null and "" as 0 or the empty word, which sorts first ascending, and a descending sort turns a
 * blank ranked last into first. The grid sorts one column at a time, so the sorted column
 * decides what is blank.
 */
export function getBlanksLastSortedRowModel<TData>(): (table: Table<TData>) => () => RowModel<TData> {
  return (table) => {
    const sorted = getSortedRowModel<TData>()(table);
    let last: { input: RowModel<TData>; output: RowModel<TData> } | undefined;
    return () => {
      const input = sorted();
      const columnId = table.getState().sorting.at(0)?.id;
      if (columnId === undefined) {
        return input;
      }
      if (last?.input !== input) {
        last = { input, output: blanksLast(input, columnId) };
      }
      return last.output;
    };
  };
}

function blanksLast<TData>(model: RowModel<TData>, columnId: string): RowModel<TData> {
  const isBlank = (row: Row<TData>) => isBlankValue(row.getValue(columnId));
  const blanks = model.rows.filter(isBlank).sort((left, right) => left.index - right.index);
  const rows = [...model.rows.filter((row) => !isBlank(row)), ...blanks];
  const flatRows = rows.flatMap((row) => [row, ...row.getLeafRows()]);
  return { rows, flatRows, rowsById: model.rowsById };
}

/**
 * The column filters the grid opens with: each enumerated column that starts on some values, and
 * each date column that starts on a span, resolved against `now`.
 */
export function initialFilters<TData>(
  table: Table<TData>,
  preferences: DisplayPreferences,
  now: number = Date.now(),
): { id: string; value: EnumFilter | DateFilter }[] {
  return table.getAllLeafColumns().flatMap((column): { id: string; value: EnumFilter | DateFilter }[] => {
    const type = columnTypeOf(column);
    if (type?.kind === "enum") {
      return type.initial && type.initial.length > 0
        ? [{ id: column.id, value: { kind: "enum" as const, values: type.initial, match: "any" as const } }]
        : [];
    }
    if ((type?.kind === "date" || type?.kind === "datetime" || type?.kind === "dateRange") && type.initial) {
      const span = type.initial;
      return [{ id: column.id, value: { kind: "date" as const, span, ...resolveSpan(span, now, preferences), timeZone: preferences.timeZone, match: "overlaps" as const } }];
    }
    return [];
  });
}

/** A date filter on a span that moves with the clock: relative ("Past 2 hours") or calendar ("Today"), never a picked range. */
function movesWithClock(value: unknown): value is DateFilter {
  return (value as DataGridFilter).kind === "date" && (value as DateFilter).span.kind !== "between";
}

/** Whether any of the column filters is a date span that moves with the clock (#1852). */
export function hasClockSpan(filters: readonly { value: unknown }[]): boolean {
  return filters.some(({ value }) => movesWithClock(value));
}

/**
 * The column filters with each date span that moves with the clock resolved again at `now`
 * (#1852), so a grid left open keeps matching what its chip says: after an hour, "Past 2 hours"
 * still means the two hours before now. A range picked or typed (`between`) is fixed and kept.
 */
export function filtersResolvedAt<Filter extends { id: string; value: unknown }>(
  filters: readonly Filter[],
  now: number,
  preferences: DisplayPreferences,
): Filter[] {
  return filters.map((filter) =>
    movesWithClock(filter.value) ? { ...filter, value: { ...filter.value, ...resolveSpan(filter.value.span, now, preferences) } } : filter,
  );
}

/** How a number filter's match reads in the "Filtered:" line. */
function numberWord(match: NumberMatch): string {
  switch (match) {
    case "between":
      return displayString('page.shared.filterBetween');
    case "equals":
      return "=";
    case "notEqual":
      return "≠";
    case "blank":
      return displayString('page.shared.filterBlank');
    case "notBlank":
      return displayString('page.shared.filterNotBlank');
  }
}

/** A date range column's filter: its span, said as starting or ending within it where it does. */
function dateRangeWords(match: DateRangeMatch, span: string): string {
  switch (match) {
    case "overlaps":
      return span;
    case "startsWithin":
      return displayString('page.shared.filterStartsSpan', { span });
    case "endsWithin":
      return displayString('page.shared.filterEndsSpan', { span });
  }
}

/**
 * How the "Filtered:" line names a column's filter: "2 of 5" (or the ticked words for a yes/no
 * column), "all 2 of 5", "contains “rav”", "≥ 10", "Past 2 hours".
 */
export function describeFilter(
  filter: DataGridFilter,
  options: readonly DataGridOption[],
  preferences: DisplayPreferences,
  type: DataGridValueType | undefined,
): string {
  switch (filter.kind) {
    case "text":
      return filter.match === "startsWith" ? displayString('page.shared.filterStartsWithTerm', { term: filter.term }) : displayString('page.shared.filterContainsTerm', { term: filter.term });
    case "number": {
      const { from, to, match } = filter;
      if (match === "between") {
        if (from !== null && to !== null) return displayString('page.shared.filterNumberRange', { from, to });
        return from !== null ? `≥ ${from}` : `≤ ${to ?? ""}`;
      }
      return match === "equals" || match === "notEqual" ? `${numberWord(match)} ${from ?? ""}` : numberWord(match);
    }
    case "date":
    {
      const span = describeSpan(filter.span, preferences, type?.kind !== "date");
      return type?.kind === "dateRange" ? dateRangeWords(filter.match, span) : span;
    }
    case "enum": {
      if (type?.kind === "boolean") {
        return options.filter((option) => filter.values.includes(option.value)).map((option) => option.label).join(" or ");
      }
      const count = `${filter.values.length} of ${options.length}`;
      return filter.match === "all" ? `all ${count}` : count;
    }
  }
}
