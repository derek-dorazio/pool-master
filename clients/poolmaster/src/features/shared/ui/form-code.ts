import { CODE_RULES, codePatternOf, type CodeKind } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import { z } from "zod";

type Refused = { label: string; min: number; max: number };

const REFUSED_WORDS: Readonly<Record<CodeKind, (said: Refused) => string>> = {
  LEAGUE_ADDRESS: (said) => displayString('page.shared.formCodeLeagueAddress', said),
  PROFILE: (said) => displayString('page.shared.formCodeProfile', said),
};

/** What a code of this kind may hold, said of the field a refused one was typed in. */
export function codeRefusedWords(kind: CodeKind, label: string): string {
  const { minLength, maxLength } = CODE_RULES[kind];
  return REFUSED_WORDS[kind]({ label, min: minLength, max: maxLength });
}

/**
 * Typed text as a code of this kind: capitals, without what the kind does not hold or may not
 * start with, cut to its longest. A proposal only: too short a one is left as it is, and the
 * request's schema decides on save.
 */
export function proposedCode(text: string, kind: CodeKind): string {
  const { first, rest, maxLength } = CODE_RULES[kind];
  const held = text.toUpperCase().replace(new RegExp(`[^${rest}]`, "g"), "");
  return held.replace(new RegExp(`^[^${first}]+`), "").slice(0, maxLength);
}

/** Whether a field of the request's schema is this kind of code, by the pattern it was built with. */
export function isCodeOfKind(field: z.core.$ZodType, kind: CodeKind): boolean {
  const described: { pattern?: string } = z.toJSONSchema(field, { io: "input", unrepresentable: "any" });
  return described.pattern === codePatternOf(kind).source;
}
