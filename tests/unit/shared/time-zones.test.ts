import { englishLocaleFor } from '@poolmaster/contract';
import { DEFAULT_DISPLAY_LOCALE, displayTimeZoneOf } from '@poolmaster/shared/domain';

describe('englishLocaleFor: the locale a member\'s dates are written in', () => {
  it('writes a member\'s dates in English with their region\'s day order and clock, whatever their language', () => {
    expect(englishLocaleFor('de-DE')).toBe('en-DE');
    expect(englishLocaleFor('fr-CA')).toBe('en-CA');
    expect(englishLocaleFor('en-GB')).toBe('en-GB');
  });

  it('writes European English, day before month on a 24-hour clock, for a region with no English locale of its own rather than US order', () => {
    const berlinTime = { timeZone: 'Europe/Berlin', dateStyle: 'short', timeStyle: 'short' } as const;
    const instant = new Date('2026-04-09T11:40:00.000Z');

    expect(englishLocaleFor('pt-BR')).toBe('en-150');
    expect(englishLocaleFor('zh-Hant-TW')).toBe('en-150');
    expect(englishLocaleFor('es-419')).toBe('en-150');
    expect(new Intl.DateTimeFormat(englishLocaleFor('pt-BR'), berlinTime).format(instant)).toBe('09/04/2026, 13:40');
  });

  it('writes en-US for a locale with no region, none at all, or one that is not a language tag', () => {
    expect(englishLocaleFor('de')).toBe('en-US');
    expect(englishLocaleFor(null)).toBe('en-US');
    expect(englishLocaleFor(undefined)).toBe('en-US');
    expect(englishLocaleFor('not a locale!')).toBe('en-US');
  });
});

describe('DEFAULT_DISPLAY_LOCALE: the locale of a member with no locale saved', () => {
  it('is US English, the locale englishLocaleFor gives when there is no locale', () => {
    expect(DEFAULT_DISPLAY_LOCALE).toBe('en-US');
  });
});

describe('displayTimeZoneOf: the zone a member\'s dates are shown in', () => {
  it('shows a member\'s dates in the zone on their account, and in US Eastern when they have none or one the runtime does not know', () => {
    expect(displayTimeZoneOf('Europe/Berlin')).toBe('Europe/Berlin');
    expect(displayTimeZoneOf(null)).toBe('America/New_York');
    expect(displayTimeZoneOf(undefined)).toBe('America/New_York');
    expect(displayTimeZoneOf('Mars/Olympus_Mons')).toBe('America/New_York');
  });
});
