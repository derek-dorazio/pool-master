import { displayString, type DisplayStringKey } from '@poolmaster/contract/display-strings';
import type { Table } from "@tanstack/react-table";
import { Funnel } from "lucide-react";
import { Button } from "./button";
import { columnOptions, columnTypeOf, describeFilter, type DataGridFilter } from "./data-grid-filters";
import { useDisplayPreferences } from "./display-preferences";
import { formatNumber } from "./format";

/** What a grid's row is called in its row count: a counted noun, "entry" and "entries". */
export type DataGridRowNoun = Extract<DisplayStringKey, `page.shared.gridRow${string}`>;

/**
 * The line above a grid: how many rows it holds ("12 entries"), or how many of them its filters
 * and search leave ("5 of 12 entries"). While a column filter is set, every filter in force by
 * its column's name and Clear all filters follow the count.
 */
export function DataGridFilterSummary<TData>({
  countTestId,
  labelOf,
  rowNoun,
  table,
  testId,
}: {
  countTestId: string;
  /** A column's name, as its header and filter say it. */
  labelOf: (columnId: string) => string;
  rowNoun: DataGridRowNoun;
  table: Table<TData>;
  /** Names the filters' part of the line. */
  testId: string;
}) {
  const preferences = useDisplayPreferences();
  const { locale } = preferences;
  const total = table.getCoreRowModel().rows.length;
  const shown = table.getFilteredRowModel().rows.length;
  const n = formatNumber(total, locale);
  const rows = displayString(rowNoun, { count: total }, locale);
  const named = table.getState().columnFilters.map(({ id, value }) => {
    const column = table.getColumn(id);
    const filter = value as DataGridFilter;
    const options = column && filter.kind === "enum" ? columnOptions(table, column) : [];
    return `${labelOf(id)} (${describeFilter(filter, options, preferences, column && columnTypeOf(column))})`;
  });

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
      <span data-testid={countTestId}>
        {shown === total
          ? displayString('page.shared.gridCountAll', { n, rows }, locale)
          : displayString('page.shared.gridCountShown', { shown: formatNumber(shown, locale), n, rows }, locale)}
      </span>
      {named.length === 0 ? null : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1" data-testid={testId}>
          <Funnel aria-hidden="true" className="size-3.5 text-selected" fill="currentColor" />
          <span>
            <span className="font-semibold text-foreground">{displayString('page.shared.filterSummaryFiltered')}</span> {named.join(" · ")}
          </span>
          <Button data-testid={`${testId}-clear-all`} onClick={() => table.resetColumnFilters(true)} size="sm" variant="link">
            {displayString('page.shared.filterSummaryClearAllFilters')}
          </Button>
        </div>
      )}
    </div>
  );
}
