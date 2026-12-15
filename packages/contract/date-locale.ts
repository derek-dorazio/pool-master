/** English as the US writes it: the locale when a reader's region is unknown. */
const US_ENGLISH_LOCALE = 'en-US';

/** English for a region with no English locale of its own: day before month, 24-hour clock. */
const NON_US_ENGLISH_LOCALE = 'en-150';

/**
 * The locale dates are written in for a reader whose own locale is `locale` (#1088): English
 * words in that locale's region, because every page and email is English copy. So "de-DE"
 * writes "9 Apr 2026, 13:40 CEST" rather than German month words in an English sentence. A
 * region with no English locale of its own (Brazil, Japan) writes European English, never US
 * order. A locale with no region, none at all, or one that isn't a language tag writes en-US.
 *
 * Word-only, so it lives in the contract (#3347): the API resolves a member's `displayLocale`
 * with it, and the web words a signed-out visitor's dates with it from the browser's locale, so
 * both read alike in the same region.
 */
export function englishLocaleFor(locale: string | null | undefined): string {
  if (!locale) return US_ENGLISH_LOCALE;
  let region: string | undefined;
  try {
    region = new Intl.Locale(locale).region;
  } catch {
    return US_ENGLISH_LOCALE;
  }
  if (region === undefined) return US_ENGLISH_LOCALE;
  const regional = `en-${region}`;
  return new Intl.DateTimeFormat(regional).resolvedOptions().locale === regional ? regional : NON_US_ENGLISH_LOCALE;
}
