/**
 * The contract's vocabulary: what the API and the web app both name. Enums and their order lists,
 * the API's error codes, the brand, static image paths and the formatters that only word a code
 * or a number the API sent. Nothing here decides, limits, filters, sorts or derives: a screen that
 * needs such a fact reads it from an API field (`rules/architecture-principles.md` principle 4).
 *
 * The display strings are `@poolmaster/contract/display-strings` and the generated SDK is
 * `@poolmaster/contract/sdk`.
 */

export * from './enums';
export * from './enum-order';
export * from './refusals';
export * from './release-check-facts';
export * from './release-blocker-words';
export * from './scoring-family';
export * from './api-error-codes';
export * from './api-error-details';
export * from './event-name';
export * from './event-page-address';
export * from './brand';
export * from './image-paths';
export * from './sport-vocabulary';
export * from './league-nouns';
export * from './contest-rules-text';
export * from './score-text';
export * from './date-locale';
export * from './text-patterns';
export * from './code-kinds';
export { assertNever, type AssertTrue } from './assert-never';
