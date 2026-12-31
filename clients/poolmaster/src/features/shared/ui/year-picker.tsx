import { FilterPicker } from "./filter-picker";
import { yearPickerProps, type YearPickerProps } from "./year-picker-props";

/**
 * The one season picker (#1554): the `FilterPicker` labelled "Season", used wherever a page reads
 * one year at a time. On a page with `PageTabs` it goes in the header's `tabsEnd`; inside a
 * section, at the end of the section's title row. Given `param` it keeps the year in the
 * address itself, opening on the first of `years`; given `value` and `onChange` the page keeps it.
 */
export function YearPicker(props: YearPickerProps) {
  return <FilterPicker {...yearPickerProps(props)} />;
}
