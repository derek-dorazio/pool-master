/**
 * Date formatting helpers, kept out of `date-time.tsx` so that file exports only
 * components.
 *
 * Split out for `react-refresh/only-export-components` (#345 Phase 0, from #167):
 * a module that exports both a component and a plain function breaks Vite's Fast
 * Refresh for that component -- an edit triggers a full reload instead of a hot
 * update, silently losing component state.
 *
 * Every date is shown in the member's own time zone, locale and clock (#1041): the zone and
 * locale the API works out for their account (#3347), and their clock or the locale's own. A
 * visitor who isn't signed in sees the browser's own zone, and dates worded in English for the
 * browser's region by the same function the API uses (`englishLocaleFor`). Components read them with
 * `useDisplayPreferences`.
 */
import { englishLocaleFor, StartPrecision, TimeFormat } from "@poolmaster/contract";
import type { UserDto } from "@/lib/api";

export type DisplayPreferences = {
  /** IANA zone, e.g. "America/Chicago". */
  timeZone: string;
  /** BCP 47 locale, always English in the member's region, e.g. "en-US" or "en-DE". */
  locale: string;
  /** True for a 12-hour clock, false for 24-hour, undefined for the locale's own. */
  hour12: boolean | undefined;
};

/**
 * What a visitor who isn't signed in sees: the browser's own zone, English in the browser's region
 * (as the API words a member's dates), and that locale's clock.
 */
export function browserDisplayPreferences(): DisplayPreferences {
  const { timeZone, locale } = Intl.DateTimeFormat().resolvedOptions();
  return { timeZone, locale: englishLocaleFor(locale), hour12: undefined };
}

/**
 * The display preferences of the signed-in member, as the API resolves them (#3347): the zone and
 * locale it answers, and their clock. With no member, the browser's own.
 */
export function displayPreferencesOf(user: Pick<UserDto, 'displayTimeZone' | 'displayLocale' | 'timeFormat'> | null): DisplayPreferences {
  if (user === null) return browserDisplayPreferences();
  return {
    timeZone: user.displayTimeZone,
    locale: user.displayLocale,
    hour12: user.timeFormat === undefined ? undefined : user.timeFormat === TimeFormat.TWELVE_HOUR,
  };
}

function normalizeDate(value: Date | string | null | undefined) {
  if (!value) {
    return null;
  }

  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const WALL_CLOCK = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/** The wall clock in `timeZone` at `date`, field by field. */
function wallClockParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const field = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "00";
  return {
    year: field("year"),
    month: field("month"),
    day: field("day"),
    hour: field("hour"),
    minute: field("minute"),
    second: field("second"),
  };
}

/** How many midnights `timeZone` passes from one instant to a later one: 0 on the same calendar day, 1 for the next. */
export function calendarDaysBetween(from: Date, to: Date, timeZone: string): number {
  const dayOf = (date: Date) => {
    const { year, month, day } = wallClockParts(date, timeZone);
    return Date.UTC(Number(year), Number(month) - 1, Number(day)) / DAY_MS;
  };
  return dayOf(to) - dayOf(from);
}

/** How far `timeZone`'s wall clock is ahead of UTC at `date`, in milliseconds. */
function zoneOffsetMs(date: Date, timeZone: string): number {
  const wall = wallClockParts(date, timeZone);
  const wallAsUtc = Date.UTC(
    Number(wall.year),
    Number(wall.month) - 1,
    Number(wall.day),
    Number(wall.hour),
    Number(wall.minute),
    Number(wall.second),
  );
  return wallAsUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/**
 * `value` as a `datetime-local` input holds it: the wall clock in the member's zone (#1061),
 * e.g. "2026-03-12T13:00"; '' for none.
 */
export function toDateTimeLocalValue(value: Date | string | null | undefined, timeZone: string) {
  const date = normalizeDate(value);
  if (!date) {
    return "";
  }
  const wall = wallClockParts(date, timeZone);
  return `${wall.year}-${wall.month}-${wall.day}T${wall.hour}:${wall.minute}`;
}

/**
 * A fed start as a `datetime-local` input starts out for entering its time: a timed start at its
 * wall clock in the member's zone; a day-only start (held at 00:00 UTC of its day) on that day
 * itself at 00:00, never the evening before, which is where its instant falls west of UTC.
 */
export function startToDateTimeLocalValue(at: Date | string | null | undefined, precision: StartPrecision | null, timeZone: string) {
  const date = normalizeDate(at);
  if (!date) {
    return "";
  }
  return precision === StartPrecision.DATE ? `${date.toISOString().slice(0, 10)}T00:00` : toDateTimeLocalValue(date, timeZone);
}

/**
 * A `datetime-local` value, read as the wall clock in the member's zone (#1061), as the ISO
 * instant the API takes; undefined when blank or not a date and time. A time a daylight saving
 * change repeats is its first occurrence, and one the change skips moves forward by the gap
 * (2:30 on a spring-forward night is 3:30), as the browser's own entry box does.
 */
export function dateTimeLocalValueToIso(value: string | null | undefined, timeZone: string): string | undefined {
  const match = value ? WALL_CLOCK.exec(value) : null;
  if (!value || !match) {
    return undefined;
  }
  const [, year, month, day, hour, minute, second = "0"] = match;
  const wallAsUtc = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second));
  if (Number.isNaN(wallAsUtc)) {
    return undefined;
  }
  // The offsets a day either side are the zone's before and after any change near this time.
  const before = new Date(wallAsUtc - zoneOffsetMs(new Date(wallAsUtc - DAY_MS), timeZone));
  const after = new Date(wallAsUtc - zoneOffsetMs(new Date(wallAsUtc + DAY_MS), timeZone));
  const wall = value.slice(0, 16);
  const instant = toDateTimeLocalValue(before, timeZone) === wall || toDateTimeLocalValue(after, timeZone) !== wall
    ? before
    : after;
  return instant.toISOString();
}

/** A fixed day to name a zone on: its generic name ("ET", never "EST") is the same all year, so today is not asked. */
const ZONE_NAME_DATE = new Date("2026-01-01T12:00:00Z");

/** The zone's everyday name in the member's locale, e.g. "ET" or "Germany Time", for an entry box. */
export function timeZoneGenericName(preferences: DisplayPreferences) {
  return (
    new Intl.DateTimeFormat(preferences.locale, {
      timeZone: preferences.timeZone,
      timeZoneName: "shortGeneric",
    })
      .formatToParts(ZONE_NAME_DATE)
      .find((part) => part.type === "timeZoneName")?.value ?? preferences.timeZone
  );
}

/** The day `value` falls on in the member's zone, e.g. "10/26/2026". */
export function formatDateDisplay(
  value: Date | string | null | undefined,
  preferences: DisplayPreferences,
  emptyLabel = "Unavailable",
) {
  const date = normalizeDate(value);
  return date
    ? date.toLocaleDateString(preferences.locale, { timeZone: preferences.timeZone })
    : emptyLabel;
}

/** A calendar day the API states alone ("2026-02-08"), e.g. "2/8/2026": the same day in every member's zone. */
export function formatDayDisplay(day: string, preferences: DisplayPreferences) {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString(preferences.locale, { timeZone: "UTC" });
}

/** The month and year `value` falls in, in the member's zone, e.g. "Apr 2026". */
export function formatMonthYearDisplay(
  value: Date | string | null | undefined,
  preferences: DisplayPreferences,
  emptyLabel = "Unavailable",
) {
  const date = normalizeDate(value);
  return date
    ? date.toLocaleDateString(preferences.locale, { month: "short", year: "numeric", timeZone: preferences.timeZone })
    : emptyLabel;
}

/** A locale's name in the member's own language, e.g. "American English" for "en-US"; the code when it has none. */
export function localeDisplayName(locale: string, preferences: DisplayPreferences) {
  try {
    return new Intl.DisplayNames(preferences.locale, { type: "language" }).of(locale) ?? locale;
  } catch {
    return locale;
  }
}

/** A date in words, as `DateDisplay` writes it: "Oct 26, 2026, 3:04 PM EDT". A null `timeStyle` is the date alone. */
export function formatDateWords(
  value: Date | string | null | undefined,
  preferences: DisplayPreferences,
  { dateStyle = "medium", emptyLabel = "Unavailable", timeStyle = "short" }: {
    dateStyle?: Intl.DateTimeFormatOptions["dateStyle"];
    emptyLabel?: string;
    timeStyle?: Intl.DateTimeFormatOptions["timeStyle"] | null;
  } = {},
) {
  const date = normalizeDate(value);
  // dateStyle and timeStyle can't be combined with timeZoneName, so a time gets its zone appended.
  return date
    ? new Intl.DateTimeFormat(preferences.locale, {
        dateStyle,
        timeStyle: timeStyle ?? undefined,
        hour12: timeStyle ? preferences.hour12 : undefined,
        timeZone: preferences.timeZone,
      }).format(date) + (timeStyle ? ` ${timeZoneAbbreviation(date, preferences)}` : "")
    : emptyLabel;
}

/** `value` in the member's zone with the zone named, e.g. "10/26/2026, 3:04 PM EDT". */
export function formatDateTimeDisplay(
  value: Date | string | null | undefined,
  preferences: DisplayPreferences,
  emptyLabel = "Unavailable",
) {
  const date = normalizeDate(value);
  return date
    ? date.toLocaleString(preferences.locale, {
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        hour12: preferences.hour12,
        timeZone: preferences.timeZone,
        timeZoneName: "short",
      })
    : emptyLabel;
}

/** The zone's short name at `date` in the member's locale, e.g. "EDT" or "GMT+2". */
function timeZoneAbbreviation(date: Date, preferences: DisplayPreferences) {
  return (
    new Intl.DateTimeFormat(preferences.locale, {
      timeZone: preferences.timeZone,
      timeZoneName: "short",
    })
      .formatToParts(date)
      .find((part) => part.type === "timeZoneName")?.value ?? preferences.timeZone
  );
}

/** How a grid's date column writes its dates: month as a word (the default) or as a number. */
export type DateDisplayFormat = "words" | "numeric";

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** True for a calendar date with no time, such as "2027-03-05": it names a day, not an instant. */
export function isDateOnly(value: unknown): value is string {
  return typeof value === "string" && DATE_ONLY.test(value);
}

/**
 * A fact's date, written for where it stands. In a line of words (#4676): "Mar 5, 2027" or
 * "3/5/2027" in en-US, and with `withTime` the time and its zone, "Mar 5, 2027, 3:04 PM EST", as
 * `DateDisplay` writes it. `isLinedUp`, in a grid, pads every part so the rows line up (#1838):
 * "Mar 05, 2027", "03/05/2027", "03:04 PM", with no zone. A calendar date ("2027-03-05") is that
 * day wherever the member is; an instant is shown in their zone. Blank for no date.
 */
export function formatFactDate(
  value: Date | string | null | undefined,
  { format, isLinedUp, withTime }: { format: DateDisplayFormat; isLinedUp: boolean; withTime: boolean },
  preferences: DisplayPreferences,
): string {
  const date = isDateOnly(value) ? new Date(`${value}T00:00:00Z`) : normalizeDate(value);
  if (!date) {
    return "";
  }
  const hasTime = withTime && !isDateOnly(value);
  const part = isLinedUp ? "2-digit" : "numeric";
  const written = date.toLocaleString(preferences.locale, {
    year: "numeric",
    month: format === "words" ? "short" : part,
    day: part,
    ...(hasTime ? { hour: part, minute: "2-digit", hour12: preferences.hour12 } : {}),
    timeZone: isDateOnly(value) ? "UTC" : preferences.timeZone,
  });
  return hasTime && !isLinedUp ? `${written} ${timeZoneAbbreviation(date, preferences)}` : written;
}

/** The first instant of a calendar day in `timeZone`, as epoch milliseconds. */
export function startOfZonedDay(year: number, month: number, day: number, timeZone: string): number {
  const utc = new Date(Date.UTC(year, month - 1, day));
  const wall = `${utc.toISOString().slice(0, 10)}T00:00`;
  return Date.parse(dateTimeLocalValueToIso(wall, timeZone) ?? `${wall}:00Z`);
}

/** The calendar day `instant` falls on in `timeZone`: year, month (1-12) and day. */
export function zonedDay(instant: number, timeZone: string): { year: number; month: number; day: number } {
  const wall = wallClockParts(new Date(instant), timeZone);
  return { year: Number(wall.year), month: Number(wall.month), day: Number(wall.day) };
}
