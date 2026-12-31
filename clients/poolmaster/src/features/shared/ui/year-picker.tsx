import { FilterPicker } from "./filter-picker";
import { yearPickerProps, type YearPickerProps } from "./year-picker-props";

/**
 * The one season picker (#1554): the `FilterPicker` labelled "Season", used wherever a page reads
 * one year at a time. On a page with `PageTabs` it goes in the header's `tabsEnd`; inside a
 * section, at the end of the section's title row. The page keeps its own year source and address
 * handling; the picker only offers the years and hands the chosen one back.
 */
export function YearPicker(props: YearPickerProps) {
  return <FilterPicker {...yearPickerProps(props)} />;
}
