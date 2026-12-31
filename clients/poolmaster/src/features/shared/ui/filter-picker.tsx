import { ChevronDown } from "lucide-react";
import { useId } from "react";
import { Select } from "./form-field";
import { IconFrame } from "./icon";

/** One choice a filter picker offers. */
export type FilterPickerOption = {
  label: string;
  value: string;
  /** Shown as the current value but not offered in the list (a value the choices leave out). */
  hidden?: boolean;
};

/** A run of choices under a name, such as a sport's leagues under the sport. */
export type FilterPickerGroup = { label: string; options: readonly FilterPickerOption[] };

export type FilterPickerProps = {
  label: string;
  onChange: (value: string) => void;
  options: readonly (FilterPickerOption | FilterPickerGroup)[];
  testId?: string;
  /** The value being shown; it must be among `options` (a `hidden` one shows without being offered). */
  value: string;
};

/**
 * The one filter picker: one box holding a quiet label, the chosen value in bold and a down
 * arrow, gold-edged while it has the focus. It is for a filter that changes what a whole page or
 * section shows, such as a season or a sport. On a page it goes in the header's
 * `tabsEnd`; inside a section, at the end of the section's title row. Choices may come in named
 * groups. The page keeps its own value and address handling; the picker only offers the choices
 * and hands the chosen value back.
 */
export function FilterPicker({
  label,
  onChange,
  options,
  testId,
  value,
}: FilterPickerProps) {
  const id = useId();
  return (
    <div className="relative inline-flex max-w-full items-center rounded-md border border-border bg-card text-sm text-muted-foreground transition focus-within:border-primary focus-within:ring-2 focus-within:ring-ring hover:border-foreground/50 focus-within:hover:border-primary">
      <label className="shrink-0 pl-3" htmlFor={id}>{label}</label>
      <Select
        className="h-9 w-auto min-w-0 max-w-[16rem] cursor-pointer appearance-none truncate rounded-md border-0 bg-transparent py-0 pl-2 pr-9 font-semibold max-sm:h-11"
        data-testid={testId}
        id={id}
        onChange={(event) => onChange(event.target.value)}
        value={value}
      >
        {options.map((option) => ("options" in option ? (
          <optgroup key={option.label} label={option.label}>
            {option.options.map((choice) => <option hidden={choice.hidden} key={choice.value} value={choice.value}>{choice.label}</option>)}
          </optgroup>
        ) : (
          <option hidden={option.hidden} key={option.value} value={option.value}>{option.label}</option>
        )))}
      </Select>
      <IconFrame className="pointer-events-none absolute right-3 h-4 w-4" icon={ChevronDown} tone="default" />
    </div>
  );
}
