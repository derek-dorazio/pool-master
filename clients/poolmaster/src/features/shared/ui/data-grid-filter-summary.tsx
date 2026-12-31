import { displayString } from '@poolmaster/contract/display-strings';
import type { Table } from "@tanstack/react-table";
import { Funnel } from "lucide-react";
import { Button } from "./button";
import { columnOptions, columnTypeOf, describeFilter, type DataGridFilter } from "./data-grid-filters";
import { useDisplayPreferences } from "./display-preferences";
import { rowCountText, type RowNoun } from "./row-count-text";

/**
 * The line above a grid: how many rows it holds ("12 entries"), or how many of them its filters
 * and search leave ("5 of 12 entries"). While a column filter is set, every filter in force by
 * its column's name and Clear all filters follow the count.
 */
export function DataGridFilterSummary<TData>({
  countTestId,
  isCounted = true,
  labelOf,
  rowNoun,
  table,
  testId,
}: {
  countTestId: string;
  /** False while the grid has no rows to count yet: the line keeps its place and says no number. */
  isCounted?: boolean;
  /** A column's name, as its header and filter say it. */
  labelOf: (columnId: string) => string;
  rowNoun: RowNoun;
  table: Table<TData>;
  /** Names the filters' part of the line. */
  testId: string;
}) {
  const preferences = useDisplayPreferences();
  const named = table.getState().columnFilters.map(({ id, value }) => {
    const column = table.getColumn(id);
    const filter = value as DataGridFilter;
    const options = column && filter.kind === "enum" ? columnOptions(table, column) : [];
    return `${labelOf(id)} (${describeFilter(filter, options, preferences, column && columnTypeOf(column))})`;
  });

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
      {isCounted ? (
        <span data-testid={countTestId}>
          {rowCountText({
            locale: preferences.locale,
            noun: rowNoun,
            shown: table.getFilteredRowModel().rows.length,
            total: table.getCoreRowModel().rows.length,
          })}
        </span>
      ) : <span aria-hidden="true">&nbsp;</span>}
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
