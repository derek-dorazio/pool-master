/**
 * The rules a code typed by a person follows, one per kind of code, stated once. A request schema
 * builds its pattern from a rule's parts and the form reads the same parts, to say in words what a
 * code may hold and to propose one from a name, so the two cannot disagree.
 */

/** A code that names a row: a provider's league, a profile. */
export const CODE_MAX_LENGTH = 50;

export const CodeKind = {
  /** A league's code, part of its web address. */
  LEAGUE_ADDRESS: 'LEAGUE_ADDRESS',
  /** A platform profile's identifier. */
  PROFILE: 'PROFILE',
} as const;
export type CodeKind = (typeof CodeKind)[keyof typeof CodeKind];

export interface CodeRule {
  /** What the first character may be, as the body of a regular expression's character class. */
  readonly first: string;
  /** What every later character may be, written the same way. */
  readonly rest: string;
  readonly minLength: number;
  readonly maxLength: number;
}

export const CODE_RULES: Readonly<Record<CodeKind, CodeRule>> = {
  LEAGUE_ADDRESS: { first: 'A-Z0-9', rest: 'A-Z0-9', minLength: 3, maxLength: 16 },
  PROFILE: { first: 'A-Z', rest: 'A-Z0-9_', minLength: 1, maxLength: CODE_MAX_LENGTH },
};

/** The pattern a kind of code must match, built from its parts. */
export function codePatternOf(kind: CodeKind): RegExp {
  const { first, rest, minLength, maxLength } = CODE_RULES[kind];
  return new RegExp(`^[${first}][${rest}]{${minLength - 1},${maxLength - 1}}$`);
}
