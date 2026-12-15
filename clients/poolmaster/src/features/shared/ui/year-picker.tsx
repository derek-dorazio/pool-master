import { displayString } from '@poolmaster/contract/display-strings';
import { FilterPicker } from "./filter-picker";

/**
 * The one season picker (#1554): the `FilterPicker` labelled "Season", used wherever a page reads
 * one year at a time. On a page with `PageTabs` it goes in the header's `tabsEnd`; inside a
 * section, at the end of the section's title row. The page keeps its own year source and address
 * handling; the picker only offers the years and hands the chosen one back.
 */
export function YearPicker({
  onChange,
  openYears = [],
  testId,
  value,
  years,
}: {
  onChange: (year: number) => void;
  /** The years still open, from the API (#2021): each is marked Open. */
  openYears?: readonly number[];
  testId?: string;
  /** The year being read. When `years` leaves it out (a link to a year with nothing in it), it
   *  shows as the picker's value without being added to the list. */
  value: number;
  /** The years offered, in the order shown (newest first). */
  years: number[];
}) {
  return (
    <FilterPicker
      label={displayString('page.shared.yearPickerSeason')}
      onChange={(year) => onChange(Number(year))}
      options={[
        ...(years.includes(value) ? [] : [{ label: String(value), value: String(value), hidden: true }]),
        ...years.map((year) => ({ label: openYears.includes(year) ? `${String(year)} · Open` : String(year), value: String(year) })),
      ]}
      testId={testId}
      value={String(value)}
    />
  );
}
