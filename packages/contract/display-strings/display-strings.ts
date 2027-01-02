/**
 * The one way the app turns a code into words (#1956): `displayString` for any key and
 * `enumLabel` for a shared enum's value, on the one set of lookups built over the shipped
 * display-string modules. The web app and the email renderer call the same functions, so a word
 * is written once (`rules/ux-rules.md` §16 *Display Strings*).
 */
import type { SharedEnumName, SharedEnums, ProfileDisplaySection } from './display-strings-module';
import type { RefusalEnumName } from '../refusals';
import {
  createDisplayStrings,
  type CupNameIdentity,
  type CupWords,
  type DisplayStringArgs,
  type DisplayStringKey,
  type DisplayStrings,
  type EnumLabelOptions,
  type EnumWithLines,
  type ProfileIdentity,
  type ProfileWords,
  type RefusalWordsArgs,
  type SportWordLookup,
  type SportWordOptions,
  type SportWordSource,
} from './display-strings-factory';
import { DISPLAY_STRING_MODULES } from './languages';
import type { SportWordRole } from './sport-word-roles';

export * from './display-strings-factory';

const appDisplayStrings = createDisplayStrings(DISPLAY_STRING_MODULES);

/**
 * The words for a key, in the reader's language: `displayString('error.CONTEST_FULL')`,
 * `displayString('word.weekNumber', { n: 3 }, user.locale)`. `form: 'short'` gives the
 * entry's short form, or its name when it has none.
 */
export function displayString<K extends DisplayStringKey>(key: K, ...args: DisplayStringArgs<K>): string {
  return appDisplayStrings.displayString(key, ...args);
}

/**
 * What a sport's audience calls a role, in the reader's language (#1960):
 * `sportWord(Sport.GOLF, 'participant', { count: 2 })` is "golfers". A sport with no word of its
 * own reads the generic one (`word.participant`); an optional role (`rider`) may have none, and
 * reads undefined.
 */
export const sportWord: SportWordLookup = ((source: SportWordSource, role: SportWordRole, options?: SportWordOptions) =>
  appDisplayStrings.sportWord(source, role, options)) as SportWordLookup;

/**
 * The words for one value of a shared enum: `enumLabel('ContestStatus', ContestStatus.LIVE)`.
 * `form: 'short'` gives the entry's short form, or its name when it has none. `sport` reads the
 * sport's own word for a value that can have one ("Cut" for a golfer's ELIMINATED).
 */
export function enumLabel<E extends SharedEnumName>(enumName: E, code: SharedEnums[E], options?: EnumLabelOptions): string {
  return appDisplayStrings.enumLabel(enumName, code, options);
}

/**
 * Why the API refuses a thing, in the words a held control shows: `refusalWords('PicksSubmitRefusal',
 * PicksSubmitRefusal.OVER_BUDGET)`. Only an enum `RefusalEnumName` marks as one. The facts its words
 * name come with it: `refusalWords('GameSidePickRefusal', TEAM_USED, { where: 'Week 11' })`.
 */
export function refusalWords<E extends RefusalEnumName>(enumName: E, code: SharedEnums[E], ...args: RefusalWordsArgs<E>): string {
  return appDisplayStrings.refusalWords(enumName, code, ...args);
}

/**
 * The one sentence about a value of a shared enum, apart from its name:
 * `enumLine('LeaguePlan', LeaguePlan.PRO)` is who the Pro plan is for.
 */
export function enumLine<E extends EnumWithLines>(enumName: E, code: SharedEnums[E], locale?: string | null): string {
  return appDisplayStrings.enumLine(enumName, code, locale);
}

/**
 * An API error's words, its own (`error.<CODE>`) or a screen's for it, filled with the facts the
 * refusal states and the values the screen passes; undefined when they name one that is missing,
 * so a sentence with a hole in it is never shown.
 */
export function errorWords(...args: Parameters<DisplayStrings['errorWords']>): string | undefined {
  return appDisplayStrings.errorWords(...args);
}

/**
 * Whether a key has words: a key built at run time, such as an error code the API sent with the
 * screen's context (`error.CONTEST_ENTRY_LOCKED.pickEm`), is checked before it is looked up.
 */
export function hasDisplayString(key: string, locale?: string | null): boolean {
  return appDisplayStrings.hasDisplayString(key, locale);
}

/**
 * A cup's name, one line and (?) text in the reader's language (#2036), by its definition's name
 * kind: `cupWords({ nameKind: CupName.NAMED, properName: 'US Open' })` is "US Open Cup".
 */
export function cupWords(cup: CupNameIdentity, locale?: string | null): CupWords {
  return appDisplayStrings.cupWords(cup, locale);
}

/**
 * What commissioners and members read about a tier or pricing profile (#2194):
 * `profileWords('tierProfile', profile, locale)` gives the name and line seeded for its code,
 * or the row's own name and no line while none are seeded.
 */
export function profileWords(section: ProfileDisplaySection, profile: ProfileIdentity, locale?: string | null): ProfileWords {
  return appDisplayStrings.profileWords(section, profile, locale);
}
