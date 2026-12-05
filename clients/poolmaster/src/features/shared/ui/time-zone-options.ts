import { displayString } from '@poolmaster/shared/display-strings';
/**
 * The time zones a member picks from (#1041): the US zones first, by their everyday names, then
 * every other zone the browser knows.
 */
import { DEFAULT_DISPLAY_TIME_ZONE } from "@poolmaster/shared/domain";

export type TimeZoneOption = { value: string; label: string };

const US_TIME_ZONES: readonly TimeZoneOption[] = [
  { value: "America/New_York", get label() { return displayString('page.shared.timeZoneEastern'); } },
  { value: "America/Chicago", get label() { return displayString('page.shared.timeZoneCentral'); } },
  { value: "America/Denver", get label() { return displayString('page.shared.timeZoneMountain'); } },
  { value: "America/Phoenix", get label() { return displayString('page.shared.timeZoneArizona'); } },
  { value: "America/Los_Angeles", get label() { return displayString('page.shared.timeZonePacific'); } },
  { value: "America/Anchorage", get label() { return displayString('page.shared.timeZoneAlaska'); } },
  { value: "Pacific/Honolulu", get label() { return displayString('page.shared.timeZoneHawaii'); } },
];

/** The US zones, then the rest A to Z, and `current` too when it is a zone neither list names. */
export function timeZoneOptions(current?: string | null): { us: TimeZoneOption[]; other: TimeZoneOption[] } {
  const usValues = new Set(US_TIME_ZONES.map((option) => option.value));
  const others = Intl.supportedValuesOf("timeZone").filter((zone) => !usValues.has(zone));
  if (current && !usValues.has(current) && !others.includes(current)) {
    others.push(current);
    others.sort();
  }
  return {
    us: [...US_TIME_ZONES],
    other: others.map((zone) => ({ value: zone, label: timeZoneLabel(zone) })),
  };
}

/** A zone's name on screen: a US zone's everyday name, such as "Eastern (New York)", else its id spaced out. */
export function timeZoneLabel(zone: string): string {
  return US_TIME_ZONES.find((option) => option.value === zone)?.label ?? zone.replaceAll("_", " ");
}

/** The zone this browser is set to, for a signup form to start from; US Eastern if it reports none. */
export function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_DISPLAY_TIME_ZONE;
}

/** The locale this browser formats in, e.g. "en-US", sent at signup. */
export function browserLocale(): string {
  return Intl.DateTimeFormat().resolvedOptions().locale;
}
