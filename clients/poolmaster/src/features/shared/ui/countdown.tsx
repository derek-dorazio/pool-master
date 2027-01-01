import { displayString } from '@poolmaster/contract/display-strings';
import { cn } from "./class-names";
import { countdownUntil } from "./countdown-parts";

const toneClassNames = {
  default: { box: "border-border bg-background", figure: "text-foreground", label: "text-muted-foreground" },
  inverse: { box: "border-inverse-border bg-on-inverse-subtle", figure: "text-on-inverse", label: "text-on-inverse-muted" },
  /** On a navy hero taking entries (#1763): gold-tinted boxes, the open hero's accent. */
  inverseAccent: { box: "border-[color:var(--status-active-border)] bg-[var(--status-active-surface)]", figure: "text-on-inverse", label: "text-on-inverse-muted" },
};

export type CountdownTone = keyof typeof toneClassNames;

/**
 * Days, hours and minutes to `until`, each in its own box. Screen readers hear it as one timer,
 * `label` first ("Entries close in 2 days 3 hours 4 minutes").
 *
 * A page counts down with `TimeUntil`, which draws this; League Home's hero is its last caller, until
 * its list answers when it was read (#4401).
 *
 * - Props that matter: `until`, `now`, `label` ("Entries close in"), `tone="inverse"` on navy.
 */
export function Countdown({
  label,
  now,
  testId,
  tone = "default",
  until,
}: {
  label: string;
  now: Date;
  testId?: string;
  tone?: CountdownTone;
  until: string;
}) {
  const countdown = countdownUntil(until, now);
  const parts = [
    { id: "days", label: displayString('page.shared.countdownDays'), value: countdown.days },
    { id: "hours", label: displayString('page.shared.countdownHours'), value: countdown.hours },
    { id: "min", label: displayString('page.shared.countdownMinutes'), value: countdown.minutes },
  ];
  return (
    <time
      aria-label={displayString('page.shared.countdownAria', {
        label,
        days: countdown.days,
        dayWord: displayString('word.day', { count: countdown.days }),
        hours: countdown.hours,
        hourWord: displayString('word.hour', { count: countdown.hours }),
        minutes: countdown.minutes,
        minuteWord: displayString('word.minute', { count: countdown.minutes }),
      })}
      className="flex gap-2"
      data-testid={testId}
      dateTime={until}
      role="timer"
    >
      {parts.map((part) => (
        <span className={cn("block min-w-16 rounded-xl border px-3 py-2 text-center", toneClassNames[tone].box)} data-testid={testId ? `${testId}-${part.id}` : undefined} key={part.id}>
          <b className={cn("block font-display text-xl tabular-nums", toneClassNames[tone].figure)}>{String(part.value).padStart(2, "0")}</b>
          <span className={cn("text-xs uppercase tracking-label", toneClassNames[tone].label)}>{part.label}</span>
        </span>
      ))}
    </time>
  );
}
