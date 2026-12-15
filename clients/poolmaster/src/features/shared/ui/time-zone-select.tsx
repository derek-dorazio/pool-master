import { displayString } from '@poolmaster/contract/display-strings';
import { useMemo } from "react";
import { Select, type SelectProps } from "./form-field";
import { timeZoneOptions } from "./time-zone-options";

type TimeZoneSelectProps = Omit<SelectProps, "children"> & {
  /** The zone currently chosen, so a saved zone outside the lists still shows. */
  value?: string;
};

/** A time zone drop-down: US zones first, then every other zone (#1041). */
export function TimeZoneSelect({ value, ...props }: TimeZoneSelectProps) {
  const options = useMemo(() => timeZoneOptions(value), [value]);
  return (
    <Select value={value} {...props}>
      <optgroup label={displayString('page.shared.timeZoneSelectUnitedStates')}>
        {options.us.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </optgroup>
      <optgroup label={displayString('page.shared.timeZoneSelectOtherTimeZones')}>
        {options.other.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </optgroup>
    </Select>
  );
}
