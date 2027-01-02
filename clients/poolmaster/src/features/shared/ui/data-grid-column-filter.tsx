import { displayString } from "@poolmaster/contract/display-strings";
import type { Column, Table } from "@tanstack/react-table";
import { useState } from "react";
import { DataGridDateFilter } from "./data-grid-date-filter";
import { DataGridFilterPopup } from "./data-grid-filter-popup";
import {
  columnOptions,
  columnTypeOf,
  type DataGridFilter,
  type DataGridOption,
  type EnumMatch,
  type NumberMatch,
  type TextMatch,
} from "./data-grid-filters";
import { Checkbox, InputFrame, SelectFrame } from "./form-field";

export type ColumnFilterProps<TData> = {
  column: Column<TData>;
  label: string;
  table: Table<TData>;
  testId: string;
};

/** An enum list longer than this gets a search box; a shorter one is read at a glance. */
const SEARCH_ABOVE = 8;

/** A column's filter in its header, by the column's type: a checkbox list, a text match, a number match or a date span. */
export function DataGridColumnFilter<TData>(props: ColumnFilterProps<TData>) {
  switch (columnTypeOf(props.column)?.kind) {
    case "enum":
    case "boolean":
      return <EnumColumnFilter {...props} />;
    case "text":
      return <TextColumnFilter {...props} />;
    case "number":
      return <NumberColumnFilter {...props} />;
    case "date":
    case "datetime":
    case "dateRange":
      return <DataGridDateFilter {...props} />;
    case undefined:
      return null;
  }
}

function currentFilter<TData>(column: Column<TData>): DataGridFilter | undefined {
  return column.getFilterValue() as DataGridFilter | undefined;
}

/**
 * An enumerated column's filter: a checkbox per value, Select all, a search box for a long list,
 * and Match any or Match all for a column holding several values per cell. Nothing ticked can't be
 * applied; Clear is how the filter goes.
 */
function EnumColumnFilter<TData>({ column, label, table, testId }: ColumnFilterProps<TData>) {
  const options = columnOptions(table, column);
  const type = columnTypeOf(column);
  const manyPerCell = type?.kind === "enum" && type.manyPerCell === true;
  const [open, setOpen] = useState(false);
  const [ticked, setTicked] = useState<readonly string[]>([]);
  const [match, setMatch] = useState<EnumMatch>("any");
  const [search, setSearch] = useState("");

  const onOpenChange = (next: boolean) => {
    if (next) {
      const filter = currentFilter(column);
      // No filter in force reads as every value ticked.
      setTicked(filter?.kind === "enum" ? filter.values : options.map((option) => option.value));
      setMatch(filter?.kind === "enum" ? filter.match : "any");
      setSearch("");
    }
    setOpen(next);
  };
  const apply = () => {
    const everyValue = ticked.length === options.length && match === "any";
    column.setFilterValue(everyValue ? undefined : { kind: "enum", values: ticked, match });
    setOpen(false);
  };

  const term = search.trim().toLowerCase();
  const shown = term ? options.filter((option) => option.label.toLowerCase().includes(term)) : options;
  const shownTicked = shown.filter((option) => ticked.includes(option.value)).length;
  const toggle = (option: DataGridOption, checked: boolean) =>
    setTicked((current) =>
      options
        .map(({ value }) => value)
        .filter((value) => (value === option.value ? checked : current.includes(value))),
    );
  // Select all ticks or unticks the values the search shows, leaving the others as they are.
  const selectAll = (checked: boolean) => {
    const shownValues = new Set(shown.map((option) => option.value));
    setTicked((current) =>
      options.map(({ value }) => value).filter((value) => (shownValues.has(value) ? checked : current.includes(value))),
    );
  };

  return (
    <DataGridFilterPopup
      canApply={ticked.length > 0}
      help={
        manyPerCell
          ? displayString('page.shared.columnFilterTickTheValues')
          : displayString('page.shared.columnFilterTickTheValues2')
      }
      {...filterControls(column, setOpen)}
      label={label}
      onApply={apply}
      onOpenChange={onOpenChange}
      open={open}
      testId={testId}
    >
      {manyPerCell ? (
        <SelectFrame
          aria-label={displayString('page.shared.columnFilterMatch')}
          className="h-8 py-1 text-xs"
          data-testid={`${testId}-match`}
          onChange={(event) => setMatch(event.target.value === "all" ? "all" : "any")}
          value={match}
        >
          <option value="any">{displayString('page.shared.columnFilterMatchAny')}</option>
          <option value="all">{displayString('page.shared.columnFilterMatchAll')}</option>
        </SelectFrame>
      ) : null}
      {options.length > SEARCH_ABOVE ? (
        <InputFrame
          aria-label={displayString('page.shared.columnFilterSearchLabelValues', { label })}
          className="h-8 py-1 text-xs sm:text-xs"
          data-testid={`${testId}-search`}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={displayString('page.shared.columnFilterSearchValues')}
          type="search"
          value={search}
        />
      ) : null}
      <label className="flex items-center gap-2 font-medium">
        <Checkbox
          checked={shown.length > 0 && shownTicked === shown.length}
          data-testid={`${testId}-all`}
          indeterminate={shownTicked > 0 && shownTicked < shown.length}
          onChange={(event) => selectAll(event.target.checked)}
        />
        {displayString('page.shared.columnFilterSelectAll')}
      </label>
      <div className="grid max-h-60 gap-1.5 overflow-y-auto p-1.5">
        {shown.map((option) => (
          <label className="flex items-center gap-2" key={option.value}>
            <Checkbox
              checked={ticked.includes(option.value)}
              data-testid={`${testId}-option-${option.value}`}
              onChange={(event) => toggle(option, event.target.checked)}
            />
            <span className="min-w-0 truncate">{option.label}</span>
          </label>
        ))}
      </div>
    </DataGridFilterPopup>
  );
}

/** A text column's filter: rows whose value contains, or starts with, what is typed, ignoring case. */
function TextColumnFilter<TData>({ column, label, testId }: ColumnFilterProps<TData>) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const [match, setMatch] = useState<TextMatch>("contains");

  const onOpenChange = (next: boolean) => {
    if (next) {
      const filter = currentFilter(column);
      setTerm(filter?.kind === "text" ? filter.term : "");
      setMatch(filter?.kind === "text" ? filter.match : "contains");
    }
    setOpen(next);
  };
  const apply = () => {
    column.setFilterValue(term.trim() ? { kind: "text", term: term.trim(), match } : undefined);
    setOpen(false);
  };

  return (
    <DataGridFilterPopup
      canApply
      help={displayString('page.shared.columnFilterTypeToMatch')}
      {...filterControls(column, setOpen)}
      label={label}
      onApply={apply}
      onOpenChange={onOpenChange}
      open={open}
      testId={testId}
    >
      <div className="flex gap-2">
        <InputFrame
          aria-label={match === "startsWith" ? displayString('page.shared.columnFilterStartsWithLabel', { label }) : displayString('page.shared.columnFilterContainsLabel', { label })}
          className="h-9 min-w-0 flex-1 text-sm"
          data-autofocus=""
          data-testid={`${testId}-term`}
          onChange={(event) => setTerm(event.target.value)}
          placeholder={displayString(match === "startsWith" ? "word.startsWith" : "word.contains")}
          value={term}
        />
        <MatchSelect
          onChange={(value) => setMatch(value === "startsWith" ? "startsWith" : "contains")}
          options={textMatches()}
          symbol="≈"
          testId={testId}
          value={match}
        />
      </div>
    </DataGridFilterPopup>
  );
}

function textMatches(): readonly DataGridOption[] {
  return [
  { value: "contains", label: displayString("word.contains") },
  { value: "startsWith", label: displayString("word.startsWith") },
  ];
}

function numberMatches(): readonly DataGridOption[] {
  return [
  { value: "between", label: displayString("word.between") },
  { value: "equals", label: displayString("word.equals") },
  { value: "notEqual", label: displayString("word.notEqual") },
  { value: "blank", label: displayString("word.isBlank") },
  { value: "notBlank", label: displayString("word.isNotBlank") },
  ];
}

/**
 * The small match button beside a filter's input: a compact list of the ways the input can
 * match, marked with the type's symbol (≈ for text, ↔ for numbers).
 */
export function MatchSelect({
  onChange,
  options,
  symbol,
  testId,
  value,
}: {
  onChange: (value: string) => void;
  options: readonly DataGridOption[];
  symbol: string;
  testId: string;
  value: string;
}) {
  return (
    <label className="relative flex shrink-0 items-center">
      <span aria-hidden="true" className="pointer-events-none absolute left-2 text-xs text-muted-foreground">
        {symbol}
      </span>
      <SelectFrame
        aria-label={displayString('page.shared.columnFilterMatch')}
        className="h-9 w-auto py-1 pl-6 text-xs"
        data-testid={`${testId}-match`}
        onChange={(event) => onChange(event.target.value)}
        value={value}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </SelectFrame>
    </label>
  );
}

function isNumberMatch(value: string): value is NumberMatch {
  return numberMatches().some((option) => option.value === value);
}

/** A number typed in a box: null when blank or not a number. */
function numberOf(text: string): number | null {
  const trimmed = text.trim();
  const value = trimmed === "" ? Number.NaN : Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

/**
 * A number column's filter: From and To for Between (either or both), one value for Equals and
 * Not equal, nothing for the blank tests.
 */
function NumberColumnFilter<TData>({ column, label, testId }: ColumnFilterProps<TData>) {
  const [open, setOpen] = useState(false);
  const [match, setMatch] = useState<NumberMatch>("between");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  const onOpenChange = (next: boolean) => {
    if (next) {
      const filter = currentFilter(column);
      setMatch(filter?.kind === "number" ? filter.match : "between");
      setFrom(filter?.kind === "number" && filter.from !== null ? String(filter.from) : "");
      setTo(filter?.kind === "number" && filter.to !== null ? String(filter.to) : "");
    }
    setOpen(next);
  };
  const needsValue = match === "equals" || match === "notEqual";
  const fromValue = numberOf(from);
  const toValue = numberOf(to);
  const canApply =
    match === "between" ? fromValue !== null || toValue !== null : needsValue ? fromValue !== null : true;
  const apply = () => {
    column.setFilterValue({
      kind: "number",
      match,
      from: match === "between" || needsValue ? fromValue : null,
      to: match === "between" ? toValue : null,
    });
    setOpen(false);
  };

  return (
    <DataGridFilterPopup
      canApply={canApply}
      help={displayString('page.shared.columnFilterBetweenShowsRows')}
      {...filterControls(column, setOpen)}
      label={label}
      onApply={apply}
      onOpenChange={onOpenChange}
      open={open}
      testId={testId}
    >
      <div className="flex items-center gap-2">
        {match === "between" || needsValue ? (
          <InputFrame
            aria-label={match === "between" ? displayString('page.shared.dateFilterFrom', { label }) : displayString('page.shared.columnFilterValueOf', { label })}
            className="h-9 min-w-0 flex-1 text-sm"
            data-autofocus=""
            data-testid={`${testId}-from`}
            inputMode="decimal"
            onChange={(event) => setFrom(event.target.value)}
            placeholder={match === "between" ? displayString('page.shared.columnFilterFrom') : displayString('page.shared.columnFilterValue')}
            value={from}
          />
        ) : null}
        {match === "between" ? (
          <InputFrame
            aria-label={displayString('page.shared.dateFilterTo', { label })}
            className="h-9 min-w-0 flex-1 text-sm"
            data-testid={`${testId}-to`}
            inputMode="decimal"
            onChange={(event) => setTo(event.target.value)}
            placeholder={displayString('page.shared.columnFilterTo')}
            value={to}
          />
        ) : null}
        <MatchSelect
          onChange={(value) => setMatch(isNumberMatch(value) ? value : "between")}
          options={numberMatches()}
          symbol="↔"
          testId={testId}
          value={match}
        />
      </div>
    </DataGridFilterPopup>
  );
}

/** A filter popup's filtered mark and its Clear, which removes the column's filter and closes it. */
function filterControls<TData>(column: Column<TData>, setOpen: (open: boolean) => void) {
  return {
    isFiltered: currentFilter(column) !== undefined,
    onClear: () => {
      column.setFilterValue(undefined);
      setOpen(false);
    },
  };
}
