import type { ComponentProps } from "react";
import type { Unstyled } from "./class-names";
import { formatDateWords, timeZoneGenericName } from "./date-time-format";
import { useDisplayPreferences } from "./display-preferences";
import { InputFrame } from "./form-field";

type DateDisplayProps = {
  dateStyle?: Intl.DateTimeFormatOptions["dateStyle"];
  emptyLabel?: string;
  /** `null` shows the date alone. */
  timeStyle?: Intl.DateTimeFormatOptions["timeStyle"] | null;
  /** `inherit` takes the colour of the line around it, such as a row's muted fact line. */
  tone?: "default" | "inherit";
  value: Date | string | null | undefined;
};

/**
 * A date in the viewer's zone and format.
 *
 * - Props that matter: `tone="inherit"` takes the colour of the line around it, so pages never
 *   pass a colour class.
 */
export function DateDisplay({
  dateStyle,
  emptyLabel,
  timeStyle,
  tone = "default",
  value,
}: DateDisplayProps) {
  const preferences = useDisplayPreferences();
  const formatted = formatDateWords(value, preferences, { dateStyle, emptyLabel, timeStyle });

  return <span className={tone === "default" ? "text-foreground" : undefined}>{formatted}</span>;
}

type DateTimeFieldProps = Unstyled<Omit<ComponentProps<"input">, "type">>;

/**
 * A date and time entry box. Its value is the wall clock in the member's zone (#1061), named
 * beside it; convert with `toDateTimeLocalValue` and `dateTimeLocalValueToIso`.
 *
 * - Props that matter: convert with `toDateTimeLocalValue` and `dateTimeLocalValueToIso`.
 */
export function DateTimeField(props: DateTimeFieldProps) {
  const preferences = useDisplayPreferences();
  return (
    <div className="flex items-center gap-2">
      <InputFrame className="flex-1" type="datetime-local" {...props} />
      <span className="shrink-0 text-sm text-muted-foreground">{timeZoneGenericName(preferences)}</span>
    </div>
  );
}
