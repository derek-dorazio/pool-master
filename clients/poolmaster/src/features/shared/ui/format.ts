/**
 * The one home for how the app writes a value on screen (#1587): places, points, counts,
 * money and dates. Pages import from here (or from the shared UI index, which re-exports
 * it) rather than calling `toLocaleString`, `toFixed` or `Intl` themselves; the
 * `poolmaster/no-inline-display-format` lint rule keeps it that way.
 *
 * Numbers follow the viewer's locale, as dates already do: the `locale` on their display
 * preferences (`useDisplayPreferences().locale`), which is en-US when they haven't set one.
 * A UK viewer sees "1,000"; a German one "1.000". Places ("1st", "T2") and counted nouns
 * read display strings, with the ordinal form chosen by the language's own ordinal rules.
 */
import { displayString, SOURCE_LOCALE, type DisplayStringKey } from "@poolmaster/contract/display-strings";

export {
  formatDateDisplay,
  formatDateTimeDisplay,
  timeZoneGenericName,
  type DisplayPreferences,
} from "./date-time-format";

/** The number formats the app uses, one `Intl.NumberFormat` per kind and locale. */
const NUMBER_FORMAT_OPTIONS = {
  /** Counts and limits: whole numbers, grouped. */
  whole: { maximumFractionDigits: 0 },
  /** Points to one decimal place when there is one: "612.5", "600". */
  tenths: { minimumFractionDigits: 0, maximumFractionDigits: 1 },
  /** Whole US dollars: "$49". */
  dollars: { style: "currency", currency: "USD", minimumFractionDigits: 0, maximumFractionDigits: 0 },
  /** US dollars and cents, both digits: "$12.50". */
  dollarsAndCents: { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 },
  /** An amount beside its own "$" mark, both digits of cents: "1,250.00". */
  amount: { minimumFractionDigits: 2, maximumFractionDigits: 2 },
} as const satisfies Record<string, Intl.NumberFormatOptions>;

type NumberKind = keyof typeof NUMBER_FORMAT_OPTIONS;

const numberFormats = new Map<string, Intl.NumberFormat>();

function numberFormat(kind: NumberKind, locale: string): Intl.NumberFormat {
  const key = `${kind}|${locale}`;
  let format = numberFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, NUMBER_FORMAT_OPTIONS[kind]);
    numberFormats.set(key, format);
  }
  return format;
}

/** A whole number in the viewer's locale: "1,000" (en-US), "1.000" (en-DE). */
export function formatNumber(value: number, locale: string): string {
  return numberFormat("whole", locale).format(value);
}

/** Cup points arrive in tenths of a point: 6125 reads "612.5", 6000 reads "600". */
export function formatCupPoints(tenths: number, locale: string): string {
  return numberFormat("tenths", locale).format(tenths / 10);
}

/** A player's rating to one decimal place when there is one: "22.7", "11". */
export function formatRating(rating: number, locale: string): string {
  return numberFormat("tenths", locale).format(rating);
}

/** Cup points with their noun: "1 point", "612.5 points". */
export function formatCupPointsCount(tenths: number, locale: string): string {
  return displayString("page.shared.cupPoints", { count: tenths / 10, n: formatCupPoints(tenths, locale) }, locale);
}

/** What an entry or one of its picks has scored, in short: "1 pt", "12 pts", and a dash before it has a score. */
export function formatScoredPoints(points: number | null): string {
  return points === null ? "—" : displayString("page.shared.scoredPoints", { count: points });
}

/** A price in US cents, in the viewer's locale: "$10", "$12.50" (en-US), "US$10" (en-GB). */
export function formatMoneyCents(cents: number, locale: string): string {
  return numberFormat(cents % 100 === 0 ? "dollars" : "dollarsAndCents", locale).format(cents / 100);
}

/**
 * US cents as a form's money box holds them, always with both digits of cents: "1,250.00". A value
 * a person types back is written one way for everyone, the way the box reads it, whatever their
 * locale: "1.250" typed for a thousand would otherwise be read as a dollar and a quarter.
 */
export function formatMoneyTyped(cents: number): string {
  return numberFormat("amount", SOURCE_LOCALE).format(cents / 100);
}

/** US cents in a money box's messages, written as the box writes them: "$1,250.00". */
export function formatMoneyTypedWithMark(cents: number): string {
  return numberFormat("dollarsAndCents", SOURCE_LOCALE).format(cents / 100);
}

/**
 * Numbers as a comma-separated list, digits only: "10, 6, 3". For a value a member types
 * back into a form box, so it is never grouped ("1000", not "1,000") and reads back the same.
 */
export function formatNumberList(values: readonly number[]): string {
  return values.join(", ");
}

/** Words as one list in the viewer's language: "3rd, 5th, and 11th". */
export function formatAndList(items: readonly string[], locale?: string): string {
  return new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(items);
}

/** Words as one choice in the viewer's language: "odds, a seed, or a rank". */
export function formatOrList(items: readonly string[], locale?: string): string {
  return new Intl.ListFormat(locale, { style: "long", type: "disjunction" }).format(items);
}

/** The ordinal display string for each of a language's ordinal plural categories. */
const ORDINAL_KEYS = {
  zero: "page.shared.ordinalOther",
  one: "page.shared.ordinalOne",
  two: "page.shared.ordinalTwo",
  few: "page.shared.ordinalFew",
  many: "page.shared.ordinalOther",
  other: "page.shared.ordinalOther",
} as const satisfies Record<Intl.LDMLPluralRule, DisplayStringKey>;

const ordinalRules = new Map<string, Intl.PluralRules>();

/** One `Intl.PluralRules` per locale, for ordinals. */
function ordinalRule(locale: string): Intl.PluralRules {
  let rules = ordinalRules.get(locale);
  if (!rules) {
    rules = new Intl.PluralRules(locale, { type: "ordinal" });
    ordinalRules.set(locale, rules);
  }
  return rules;
}

/**
 * A place as an ordinal: "1st", "2nd", "3rd", "11th", "22nd". The viewer's language's ordinal
 * rules (`Intl.PluralRules`) pick the form and the display strings give its words, as the
 * emails do; the app's own language when no locale is given.
 */
export function formatOrdinal(place: number, locale?: string): string {
  return displayString(ORDINAL_KEYS[ordinalRule(locale ?? SOURCE_LOCALE).select(place)], { n: place }, locale);
}

/** A ranked row's place as the server sends it: its number, and whether another row shares it. */
export type PlaceRow = { position: number; tied: boolean };

/** A place as a sentence reads it: "6th", or "T2" for a shared 2nd. */
export function formatPlace(row: PlaceRow): string {
  return row.tied ? displayString("page.shared.placeTied", { n: row.position }) : formatOrdinal(row.position);
}

/** An entry to give a short code on a board: its id and the name the code is made from. */
export type InitialsEntry = { id: string; name: string };

/** A name's words as initials are read from them: letters and digits only, upper case. */
function initialsWords(name: string): string[] {
  return name
    .split(/\s+/u)
    .map((word) => word.replace(/[^\p{L}\p{N}]/gu, "").toUpperCase())
    .filter((word) => word.length > 0);
}

/** A name's two-letter code: the first letters of its first two words, or a single word's first two. */
function twoLetterCode(words: readonly string[]): string {
  const [first = "", second = ""] = words;
  if (first === "") {
    return "?";
  }
  return second === "" ? first.slice(0, 2) : `${first[0]}${second[0]}`;
}

/** The three-letter codes a name can fall back to when its two letters are shared, best first. */
function threeLetterCodes(words: readonly string[]): string[] {
  const [first = "", second = "", third = ""] = words;
  const candidates = second === ""
    ? [first.slice(0, 3), first.length > 3 ? `${first.slice(0, 2)}${first.at(-1) ?? ""}` : ""]
    : [
      third === "" ? "" : `${first[0]}${second[0]}${third[0]}`,
      `${first[0]}${second.slice(0, 2)}`,
      `${first.slice(0, 2)}${second[0]}`,
      `${first[0]}${second[0]}${words.at(-1)?.at(-1) ?? ""}`,
    ];
  return [...new Set(candidates.filter((code) => code.length === 3))];
}

/**
 * Each entry's initials for a board too small for names (#1758): "Big Hitters" is BH, "Sharks 1"
 * S1, and a one-word "Mom" MO. When two entries share a code, each of them takes three letters
 * ("Big Hitters" BHI, "Bay Hawks" BHA), and the code's number when letters run out
 * ("MO1", "MO2" for two entries both named "Mo"). The codes depend only on the set of entries, never on their order.
 */
export function formatEntryInitials(entries: readonly InitialsEntry[]): ReadonlyMap<string, string> {
  const sorted = [...entries].sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
  const baseCodes = new Map(sorted.map((entry) => [entry.id, twoLetterCode(initialsWords(entry.name))]));
  const timesUsed = new Map<string, number>();
  for (const code of baseCodes.values()) {
    timesUsed.set(code, (timesUsed.get(code) ?? 0) + 1);
  }
  const codes = new Map<string, string>();
  const taken = new Set([...baseCodes.values()].filter((code) => timesUsed.get(code) === 1));
  for (const entry of sorted) {
    const base = baseCodes.get(entry.id) ?? "?";
    if (timesUsed.get(base) === 1) {
      codes.set(entry.id, base);
      continue;
    }
    let code = threeLetterCodes(initialsWords(entry.name)).find((candidate) => !taken.has(candidate));
    for (let number = 1; code === undefined; number += 1) {
      code = taken.has(`${base}${number}`) ? undefined : `${base}${number}`;
    }
    taken.add(code);
    codes.set(entry.id, code);
  }
  return codes;
}

/** Stands for a value there is none of yet: an entry's place before anything is scored, a team not picked, an enum column's empty cell. */
export const NOTHING_YET = "—";
