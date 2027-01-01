import { refusalWords, type RefusalWordsArgs, type SharedEnums } from "@poolmaster/contract/display-strings";
import type { RefusalEnumName } from "@poolmaster/contract";

/** Unexported, so nothing outside this file can make a `StatedRefusal`. */
const STATED: unique symbol = Symbol("a refusal the API stated");

/**
 * Why a control cannot be used now, as the API answered it, in the words the control shows. Made
 * only by `refusalOf`, from a contract enum marked as a refusal, so a reason a page works out (a
 * string, a comparison, a status) does not compile where a shared piece takes one.
 */
export type StatedRefusal = { readonly [STATED]: true; readonly words: string };

/**
 * The API's answer as the shared pieces take it: null, and so a live control, where the API refuses
 * nothing; else the refusal with its words, which are the enum's own display strings.
 *
 * `refusalOf('LeagueChangeRefusal', context.changeRefusal)`. Where the words name a fact, it is
 * given with it, from the same answer: `refusalOf('GameSidePickRefusal', side.pickRefusal, { where: side.usedInSlot?.name ?? null })`.
 *
 * Give it the field an API read answers, never an enum member a page chose by a check of its own.
 */
export function refusalOf<E extends RefusalEnumName>(enumName: E, value: SharedEnums[E] | null, ...facts: RefusalWordsArgs<E>): StatedRefusal | null {
  return value === null ? null : { [STATED]: true, words: refusalWords(enumName, value, ...facts) };
}
