import { zMaxEntriesPerSquad, zSurvivorContestRules } from '@poolmaster/contract/sdk/schemas';
import { displayString } from '@poolmaster/contract/display-strings';
import { PickEmMode, formatParticipantCount, type ContestRulesWords, type ContestType, type SportNoun } from '@poolmaster/contract';
import type { ReactElement } from 'react';
import { z } from 'zod';
import type {
  ContestConfigTemplateDto,
  ContestRulesLimitsDto,
  ContestScoringDto,
  GamePickPreviewRequest,
  RosterPickPreviewRequest,
  TieredRosterChoiceDto,
} from '@/lib/api';
import { requestNumberRange } from '@/features/shared/ui';

/**
 * What every contest rules module is made of, and what the modules share. The API's contest rules
 * are a union with one variant per contest type, and `contestType` is its tag. Everything the web
 * does with one variant (its inputs, its reading into the request, its pick preview, its words)
 * is in that variant's own file in this folder, and `contest-type-table.ts` points at it. The
 * rules form, the rules fields, the pick preview and the members sentence ask the table. No other
 * web file names a contest type: `no-restricted-imports` holds it (rules/react-ui-rules.md §5).
 *
 * Adding a contest type is one file here and one row in the table, and today also: a field of
 * its own in `ContestRulesValues`, `CONTEST_RULES_FORM_SHAPE` and `EMPTY_CONTEST_RULES` below and
 * in the kept fields of `toContestRulesValues` (`contest-rules-form.ts`), until Create and Edit
 * contest are on the shared form and each module holds its own values (#4269); and, outside the
 * table, its picture (`FORMAT_SCENES`) and its How to Play guide (`FORMAT_GUIDES`). The compiler
 * asks for each. A module adds no limit, default or option list of its own: a field's range is
 * its request schema's, narrowed by what the template or event read allows.
 */

/** A rule's lowest and highest value. */
export type NumberRange = { min: number; max: number };

/** A range narrowed to the API's limit for the template or event, when it sends one. */
export function upTo(range: NumberRange, limit: number | null | undefined): NumberRange {
  return limit === null || limit === undefined ? range : { min: range.min, max: Math.min(range.max, limit) };
}

/** The typed value as a whole number within the rule's range, or null. */
export function parseWholeNumber(value: string, range: NumberRange) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= range.min && parsed <= range.max ? parsed : null;
}

/** The error for a count outside its range, or one that is no whole number. */
export function outOfRange(label: string, range: NumberRange) {
  return Number.isFinite(range.max)
    ? displayString('page.contests.rulesBetween', { label, min: range.min, max: range.max })
    : displayString('page.contests.rulesWholeNumber', { label, min: range.min });
}

/** "golfer", "6 golfers": a count in the sport's words. */
export function countOf(count: number, participant: SportNoun) {
  return formatParticipantCount(count, participant);
}

/** "Golfers per entry", "Horses per entry": the roster-size field's label, in the sport's words. */
export function perEntryLabel(participant: SportNoun) {
  return displayString('page.contests.rulesPerEntry', { participants: `${participant.many.charAt(0).toUpperCase()}${participant.many.slice(1)}` });
}

/**
 * What the API bounds the rules by (#2107): the template's or contest's limits, null until a
 * template is chosen, and the event's picks-per-tier choices, empty until its tiers are filled.
 * The form holds no bound of its own; without one it checks only for a whole number, and the
 * API checks the rest.
 */
export type ContestRulesBounds = {
  limits: ContestRulesLimitsDto | null;
  /** The entries-per-team limit the contest type fixes (#2629): the form shows no entry limit fields and sends that limit. Null: the commissioner sets it. */
  fixedEntryLimit: number | null;
  tieredRosterChoices: readonly TieredRosterChoiceDto[];
};

/**
 * The rules fields as the form holds them: text from the inputs, and the No limit box. Every
 * format's fields live here so switching format keeps what was typed; only the chosen format's
 * are read.
 */
export type ContestRulesValues = {
  countedScores: string;
  maxEntriesPerTeam: string;
  /** A pick'em contest scored against each game's spread (#720). */
  pickEmMode: PickEmMode;
  /** A ranked pick'em (#2165): each week picks only its games with a team ranked in the poll's top N. */
  pickEmRanked: boolean;
  /** The top N of a ranked pick'em, as typed. */
  pickEmRankedTopN: string;
  picksPerEntry: string;
  picksPerTier: string;
  rosterSize: string;
  /** How many boxes a squares entry may claim (#711). */
  maxSquaresPerEntry: string;
  /** How many weeks a survivor entry can lose before it is out (#1754): the chosen setup's until changed; null only before a setup fills the form. */
  survivorLives: number | null;
  /** Whether a survivor entry may pick its teams again once it has used every team (#787). */
  survivorReuseTeams: boolean;
  unlimitedEntries: boolean;
};

/** The rules fields' checks, which the create and edit forms extend with their own fields. */
export const CONTEST_RULES_FORM_SHAPE = {
  countedScores: z.string(),
  maxEntriesPerTeam: z.string(),
  maxSquaresPerEntry: z.string(),
  pickEmMode: z.enum(PickEmMode),
  pickEmRanked: z.boolean(),
  pickEmRankedTopN: z.string(),
  picksPerEntry: z.string(),
  picksPerTier: z.string(),
  rosterSize: z.string(),
  survivorLives: zSurvivorContestRules.shape.lives.nullable(),
  survivorReuseTeams: z.boolean(),
  unlimitedEntries: z.boolean(),
} satisfies { [Field in keyof ContestRulesValues]: z.ZodType<ContestRulesValues[Field]> };

/**
 * Where the rules fields start before a preset or a saved contest fills them: blank. Every rule's
 * starting value is the chosen setup's, from the API (its template's rules, #2629); the form holds
 * none of its own, and nothing is sent until a setup is chosen.
 */
export const EMPTY_CONTEST_RULES: ContestRulesValues = {
  countedScores: '',
  maxEntriesPerTeam: '',
  pickEmMode: PickEmMode.STRAIGHT_UP,
  pickEmRanked: false,
  pickEmRankedTopN: '',
  picksPerEntry: '',
  picksPerTier: '',
  rosterSize: '',
  maxSquaresPerEntry: '',
  survivorLives: null,
  survivorReuseTeams: false,
  unlimitedEntries: false,
};

/**
 * The rules the fields describe, every value set (#3162): the shape the API answers a template's
 * and a contest's rules in, without the scoring it carries (#3379), which the scoring fields set. The preview words it and the request sends it; nothing after the form
 * fills in a value the commissioner left out, because the form starts from the setup's own.
 */
export type ContestRulesDraft = ContestConfigTemplateDto['configuration'] extends infer Each
  ? Each extends unknown ? Omit<Each, 'scoring'> : never
  : never;

/** One variant of the rules, by its tag. */
export type RulesDraftOf<Type extends ContestType> = Extract<ContestRulesDraft, { contestType: Type }>;

/** The rules read from the form, or the first thing wrong with them in the words the form shows. */
export type RulesResult<Type extends ContestType = ContestType> =
  | { configuration: RulesDraftOf<Type>; error: null }
  | { configuration: null; error: string };

/** The range of entries per member, as the rules request schema states it. */
export const ENTRIES_PER_MEMBER_RANGE = requestNumberRange(zMaxEntriesPerSquad.unwrap());

/**
 * Entries per member, the part of the rules every format shares: null sends unlimited (#2626).
 * Where the contest type fixes the limit (#2629) the form sends that limit, the API's.
 */
export function withEntryLimit<Rules extends object>(values: ContestRulesValues, rules: Rules):
  | { configuration: Rules & { maxEntriesPerSquad: number | null }; error: null }
  | { configuration: null; error: string } {
  if (values.unlimitedEntries) {
    return { configuration: { ...rules, maxEntriesPerSquad: null }, error: null };
  }
  const maxEntriesPerSquad = parseWholeNumber(values.maxEntriesPerTeam, ENTRIES_PER_MEMBER_RANGE);
  if (maxEntriesPerSquad === null) {
    return { configuration: null, error: outOfRange(displayString('page.contests.rulesEntriesPerMember'), ENTRIES_PER_MEMBER_RANGE) };
  }
  return { configuration: { ...rules, maxEntriesPerSquad }, error: null };
}

/** What a variant's reading of the form is given: the API's bounds and the sport's word for a competitor. */
export type RulesContext = {
  bounds: ContestRulesBounds;
  /** What the event's sport calls a competitor: "golfer", "horse". */
  participant: SportNoun;
};

/** What a variant's inputs are given. */
export type RulesInputsProps = RulesContext & {
  onChange: (next: Partial<ContestRulesValues>) => void;
  /** The event's salary cap, or null while its field is unpriced. */
  salaryCap: number | null;
  tierCount: number;
  values: ContestRulesValues;
};

/** Which screen a game setup's picks are made on: a list with a pick on each game, a list with one pick among them, or a bracket. */
export type GamePreviewScreen = 'eachGame' | 'onePick' | 'bracket';

/** The setup's rules as a pick preview reads them: a roster setup's, or a game setup's. */
export type PreviewRules =
  | { kind: 'roster'; rules: RosterPickPreviewRequest['rules'] }
  | { kind: 'games'; screen: GamePreviewScreen; rules: GamePickPreviewRequest['rules']; pickBasis: GamePickPreviewRequest['pickBasis'] };

/**
 * Everything the web does with one variant of the contest rules. The table gives the module for a
 * contest type; nothing but the table reads a module by name, except a screen that exists for
 * one contest type only.
 */
export type ContestRulesModule<Type extends ContestType> = {
  /** The variant's own inputs, in order, with their labels and words. The entry limit, which every variant shares, is not among them. */
  inputs: (props: RulesInputsProps) => ReactElement;
  /** The variant's rules as the form's values state them, to send, or the first thing wrong with them. */
  parse: (values: ContestRulesValues, context: RulesContext) => RulesResult<Type>;
  /** The form's values for the variant's own fields, from a saved configuration or a preset. */
  toValues: (configuration: RulesDraftOf<Type>) => Partial<ContestRulesValues>;
  /**
   * The rules as the pick preview's request takes them, or null for a variant with no pick screen
   * to preview. `pickBasis` is the setup's, where its scoring has one.
   */
  preview: (configuration: RulesDraftOf<Type>, pickBasis: GamePickPreviewRequest['pickBasis']) => PreviewRules | null;
  /** The rules as the rules sentence words them, with the scoring the contest will have where the sentence names it. */
  words: (configuration: RulesDraftOf<Type>, scoring: ContestScoringDto) => ContestRulesWords;
  /**
   * The values that follow the event rather than the commissioner: what changes when the event's
   * bounds or the chosen preset's rules arrive, or null when nothing does. Only a variant with
   * such a field has it.
   */
  followEvent?: (values: ContestRulesValues, preset: ContestRulesDraft | null, bounds: ContestRulesBounds) => Partial<ContestRulesValues> | null;
};
