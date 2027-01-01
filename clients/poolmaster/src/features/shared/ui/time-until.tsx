import { displayString } from "@poolmaster/contract/display-strings";
import { useEffect, useState, type ReactNode } from "react";
import type { AsOf } from "@/lib/timed-read";
import { upperFirst } from "@/lib/upper-first";
import { Countdown, type CountdownTone } from "./countdown";
import { countdownUntil } from "./countdown-parts";
import { calendarDaysBetween } from "./date-time-format";
import { useDisplayPreferences } from "./display-preferences";
import { Text } from "./text";

const MINUTE_MS = 60_000;
/** Below this many days a wait is counted in days, from it on in whole weeks. */
const DAYS_BEFORE_WEEKS = 14;

/** `short`: the two largest units that say it, and the same in whole words for a screen reader. */
function shortWords(until: string, now: Date): { shown: string; spoken: string } {
  const { days, hours, minutes } = countdownUntil(until, now);
  const dayWord = displayString("word.day", { count: days });
  const hourWord = displayString("word.hour", { count: hours });
  const minuteWord = displayString("word.minute", { count: minutes });
  if (days > 0) {
    return {
      shown: displayString("page.shared.timeUntilDaysHours", { days, hours }),
      spoken: displayString("page.shared.timeUntilDaysHoursAria", { days, dayWord, hours, hourWord }),
    };
  }
  if (hours > 0) {
    return {
      shown: displayString("page.shared.timeUntilHoursMinutes", { hours, minutes }),
      spoken: displayString("page.shared.timeUntilHoursMinutesAria", { hours, hourWord, minutes, minuteWord }),
    };
  }
  if (minutes > 0) {
    return {
      shown: displayString("page.shared.timeUntilMinutes", { minutes }),
      spoken: displayString("page.shared.timeUntilMinutesAria", { minutes, minuteWord }),
    };
  }
  return { shown: displayString("page.shared.timeUntilUnderMinute"), spoken: displayString("page.shared.timeUntilUnderMinuteAria") };
}

/** `days`: by the viewer's calendar, so "tomorrow" is the next date on it, however many hours away. */
function daysWords(until: string, now: Date, timeZone: string): string {
  const days = calendarDaysBetween(now, new Date(until), timeZone);
  if (days <= 0) return displayString("page.shared.timeUntilToday");
  if (days === 1) return displayString("page.shared.timeUntilTomorrow");
  if (days < DAYS_BEFORE_WEEKS) return displayString("page.shared.timeUntilInDays", { count: days });
  return displayString("page.shared.timeUntilInWeeks", { count: Math.floor(days / 7) });
}

/**
 * The API's present: when it answered, plus the time passed on this device since. Only the time
 * passed is the device's, so one whose clock is wrong counts the same. Moves on when the minutes
 * left change, the last time as the moment itself comes, and then stops.
 */
function useApiNow(until: string, asOf: AsOf | null): Date | null {
  const [deviceNow, setDeviceNow] = useState(() => Date.now());
  const now = asOf === null ? null : Date.parse(asOf.answeredAt) + Math.max(0, deviceNow - asOf.receivedAt);
  const remaining = now === null ? 0 : Date.parse(until) - now;
  useEffect(() => {
    if (remaining <= 0) return;
    // Whole minutes left change a moment after each one is reached: at 2:00 left it still says 2 minutes.
    const wait = remaining < MINUTE_MS ? remaining : (remaining % MINUTE_MS) + 1;
    const timer = window.setTimeout(() => setDeviceNow(Date.now()), wait);
    return () => window.clearTimeout(timer);
  }, [remaining]);
  return now === null ? null : new Date(now);
}

type TimeUntilProps = {
  /** The moment, as the API sent it. */
  until: string;
  /** From the timed read the moment stands on (`asOfRead`); null, drawing nothing, until it has answered. */
  asOf: AsOf | null;
  testId?: string;
} & (
  | {
    /** Days, hours and minutes, each in its own box. */
    form: "boxes";
    /** What it counts to, heard before the figures: "Entries close in". */
    label: string;
    /** Words drawn under the boxes, which go when they do. */
    caption?: string;
    /** What the boxes sit on: a card, a navy panel, or the open hero. */
    tone?: CountdownTone;
  }
  | {
    /** `short`: "2d 14h", "5h 20m", "12m". `days`: "today", "tomorrow", "in 6 days", "in 3 weeks". */
    form: "short" | "days";
    /** Words before it, which go when it does: "Entries close" in "Entries close in 6 days". */
    label?: string;
    /** Draws the row or figure the time belongs to around it, so that all of it goes when the time does. */
    around?: (time: ReactNode) => ReactNode;
  }
);

/**
 * How long until a moment the API sent, counted from the API's own clock and kept up to date by
 * itself. It only words a time: once the moment has passed it draws nothing, its label included.
 * What is true then ("Closed", "Under way") is the API's to say, in the answer the page's
 * `timedRead` asks for again.
 *
 * - Props that matter: `until`, `asOf` (`asOfRead(query)`), `form` (`boxes`, `short`, `days`),
 *   `label`. `days` starts with a capital only when it has no label. `around` draws a mark or a
 *   figure's label beside it, which must not stay behind once the time has passed.
 */
export function TimeUntil(props: TimeUntilProps) {
  const { asOf, testId, until } = props;
  const { timeZone } = useDisplayPreferences();
  const now = useApiNow(until, asOf);
  if (now === null || Date.parse(until) <= now.getTime()) return null;

  if (props.form === "boxes") {
    const boxes = <Countdown label={props.label} now={now} testId={testId} tone={props.tone} until={until} />;
    return props.caption === undefined ? boxes : (
      <div className="space-y-1">
        {boxes}
        <Text tone="muted" variant="caption">{props.caption}</Text>
      </div>
    );
  }

  const { shown, spoken } = props.form === "short" ? shortWords(until, now) : { shown: daysWords(until, now, timeZone), spoken: null };
  const time = (
    <span data-testid={testId}>
      {props.label === undefined ? null : `${props.label} `}
      <time dateTime={until}>
        {spoken === null ? (props.label === undefined ? upperFirst(shown) : shown) : (
          <>
            <span aria-hidden>{shown}</span>
            <span className="sr-only">{spoken}</span>
          </>
        )}
      </time>
    </span>
  );
  return props.around === undefined ? time : props.around(time);
}
