import { displayString } from '@poolmaster/contract/display-strings';
import type { FilterPickerProps } from "./filter-picker";

/** One season the picker offers. */
export type YearPickerYear = {
  year: number;
  /** Whether the league has closed the year, as the API says (#2021): an open one is marked Open. Left out, nothing is said of it. */
  isClosed?: boolean;
};

export type YearPickerProps = {
  testId?: string;
  /** The years offered, in the order shown (newest first). */
  years: readonly YearPickerYear[];
} & (
  | {
      onChange: (year: number) => void;
      param?: never;
      /** The year being read. When `years` leaves it out (a link to a year with nothing in it), it
       *  shows as the picker's value without being added to the list. */
      value: number;
    }
  /** The picker keeps the year in the address under `param`, opening on the first of `years`. */
  | { onChange?: never; param: string; value?: never }
);

/**
 * The season picker as data: what `YearPicker` draws, and what a section whose own read offers
 * the years gives `SectionCard`'s `trailing`.
 */
export function yearPickerProps(props: YearPickerProps): FilterPickerProps {
  const { testId, years } = props;
  const label = displayString('page.shared.yearPickerSeason');
  const offered = years.map(({ isClosed, year }) => ({ label: isClosed === false ? `${String(year)} · Open` : String(year), value: String(year) }));
  if (props.param !== undefined) {
    return { label, options: offered, param: props.param, testId };
  }
  const { onChange, value } = props;
  return {
    label,
    onChange: (year) => onChange(Number(year)),
    options: [
      ...(years.some(({ year }) => year === value) ? [] : [{ label: String(value), value: String(value), hidden: true }]),
      ...offered,
    ],
    testId,
    value: String(value),
  };
}
