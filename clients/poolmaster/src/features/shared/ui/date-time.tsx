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

/** A year box without a last date takes six digits in Chrome, so a time typed straight after the date would run into the year. */
const LAST_TYPED = "9999-12-31T23:59";

type DateTimeFieldProps = Unstyled<Omit<ComponentProps<"input">, "type">> & {
  /** The zone the wall clock is in, where it is not the member's own: a league's, from the API. */
  timeZone?: string;
};

/**
 * A date and time entry box. Its value is the wall clock in the member's zone (#1061), or in
 * `timeZone` where the page gives one, named beside it. In a form it is the builder's
 * `field.dateTime`, which converts the value too.
 *
 * - Props that matter: `timeZone`; convert with `toDateTimeLocalValue` and `dateTimeLocalValueToIso`.
 */
export function DateTimeField({ timeZone, ...props }: DateTimeFieldProps) {
  const preferences = useDisplayPreferences();
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <InputFrame className="flex-1" max={LAST_TYPED} type="datetime-local" {...props} />
      <span className="shrink-0 text-sm text-muted-foreground">{timeZoneGenericName(timeZone === undefined ? preferences : { ...preferences, timeZone })}</span>
    </div>
  );
}
