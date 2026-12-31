import { displayString } from '@poolmaster/contract/display-strings';
import type { FilterPickerProps } from "./filter-picker";

export type YearPickerProps = {
  onChange: (year: number) => void;
  /** The years still open, from the API (#2021): each is marked Open. */
  openYears?: readonly number[];
  testId?: string;
  /** The year being read. When `years` leaves it out (a link to a year with nothing in it), it
   *  shows as the picker's value without being added to the list. */
  value: number;
  /** The years offered, in the order shown (newest first). */
  years: readonly number[];
};

/**
 * The season picker as data: what `YearPicker` draws, and what a section whose own read offers
 * the years gives `SectionCard`'s `trailing`.
 */
export function yearPickerProps({ onChange, openYears = [], testId, value, years }: YearPickerProps): FilterPickerProps {
  return {
    label: displayString('page.shared.yearPickerSeason'),
    onChange: (year) => onChange(Number(year)),
    options: [
      ...(years.includes(value) ? [] : [{ label: String(value), value: String(value), hidden: true }]),
      ...years.map((year) => ({ label: openYears.includes(year) ? `${String(year)} · Open` : String(year), value: String(year) })),
    ],
    testId,
    value: String(value),
  };
}
