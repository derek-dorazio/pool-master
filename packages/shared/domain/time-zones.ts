/**
 * Display time zones (#1039). Every instant is stored in UTC; a member sees it in the IANA zone
 * on their account, picked at signup, or in US Eastern when they have none.
 */

import { englishLocaleFor } from '@poolmaster/contract';

/** The zone a member with no saved time zone sees dates and times in. */
export const DEFAULT_DISPLAY_TIME_ZONE = 'America/New_York';

/** The locale a member with no saved locale sees dates and times written in: US English. */
export const DEFAULT_DISPLAY_LOCALE = englishLocaleFor(null);

/** The most characters an account's time zone has: what `users.timezone` holds, on every way of saving one. */
export const TIME_ZONE_MAX_LENGTH = 50;
/** The most characters an account's locale has: what `users.locale` holds, on every way of saving one. */
export const LOCALE_MAX_LENGTH = 10;

/** Whether the runtime knows `timeZone` as an IANA zone, e.g. "America/Chicago". */
export function isKnownTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * The zone a member's dates are shown in (#3347): the zone on their account when the runtime knows
 * it, else US Eastern. The API answers it on the session user and writes email dates in it.
 */
export function displayTimeZoneOf(timeZone: string | null | undefined): string {
  return timeZone && isKnownTimeZone(timeZone) ? timeZone : DEFAULT_DISPLAY_TIME_ZONE;
}

/** Whether `locale` is a well-formed BCP 47 language tag, e.g. "en-US". */
export function isKnownLocale(locale: string): boolean {
  try {
    return Intl.getCanonicalLocales(locale).length === 1;
  } catch {
    return false;
  }
}
