import { FilterPicker } from "./filter-picker";
import { ViewFilter } from "./view-filter";

/** The most parts drawn as a switch; more are picked from a list. Stated here and nowhere else. */
const MAX_SWITCH_PARTS = 4;

export type PartPickerOption = { label: string; testId?: string; value: string };

/**
 * Chooses which part of one section is shown, where the parts come from data (a bracket's
 * regions): two to four are the section switch, more are the filter picker, and one part draws
 * nothing. The holder keeps the choice.
 *
 * - Props that matter: `label` (what a part is: "Region"), `options`, `value`, `onChange`.
 */
export function PartPicker({ label, onChange, options, testId, value }: {
  label: string;
  onChange: (value: string) => void;
  options: readonly PartPickerOption[];
  /** The picker's test id; a switch takes each option's own. */
  testId?: string;
  value: string;
}) {
  if (options.length < 2) return null;
  if (options.length > MAX_SWITCH_PARTS) return <FilterPicker label={label} onChange={onChange} options={options} testId={testId} value={value} />;
  return <div><ViewFilter aria-label={label} onChange={onChange} options={options} value={value} /></div>;
}
