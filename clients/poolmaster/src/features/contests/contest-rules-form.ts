import { zBudgetContestRules, zClutchCardContestRules, zMaxEntriesPerSquad, zPickEmContestRules, zRandomDrawContestRules, zSquaresContestRules, zSurvivorContestRules, zTieredContestRules } from '@poolmaster/contract/sdk/schemas';
import { displayString } from '@poolmaster/contract/display-strings';
import { ContestType, PickEmMode, formatParticipantCount, type SportNoun } from '@poolmaster/contract';
import { z } from 'zod';
import type { ContestConfigTemplateDto, ContestRulesLimitsDto, TieredRosterChoiceDto } from '@/lib/api';
import { requestNumberRange } from '@/features/shared/ui/request-bounds';

/** A rule's lowest and highest value. */
type NumberRange = { min: number; max: number };

/**
 * Each rule's range as the rules request schema states it (rules/react-ui-rules.md §5 *Form State
 * Discipline*): the form holds no bound of its own. A field the schema leaves open above takes the
 * API's limit for the template or event, when it sends one.
 */
const RULE_RANGES = {
  maxEntriesPerSquad: requestNumberRange(zMaxEntriesPerSquad.unwrap()),
  [ContestType.TIERED]: {
    picksPerTier: requestNumberRange(zTieredContestRules.shape.picksPerTier),
    countedScores: requestNumberRange(zTieredContestRules.shape.countedScores),
  },
  [ContestType.CLUTCH_CARD]: {
    picksPerTier: requestNumberRange(zClutchCardContestRules.shape.picksPerTier),
    countedScores: requestNumberRange(zClutchCardContestRules.shape.countedScores),
  },
  rosterSize: requestNumberRange(zBudgetContestRules.shape.rosterSize),
  budgetCountedScores: requestNumberRange(zBudgetContestRules.shape.countedScores),
  picksPerEntry: requestNumberRange(zRandomDrawContestRules.shape.picksPerEntry),
  drawCountedScores: requestNumberRange(zRandomDrawContestRules.shape.countedScores),
  rankedTopN: requestNumberRange(zPickEmContestRules.shape.rankedTopN.unwrap()),
  maxSquaresPerEntry: requestNumberRange(zSquaresContestRules.shape.maxSquaresPerEntry),
} as const;

/** A range narrowed to the API's limit for the template or event, when it sends one. */
function upTo(range: NumberRange, limit: number | null | undefined): NumberRange {
  return limit === null || limit === undefined ? range : { min: range.min, max: Math.min(range.max, limit) };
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

/** "golfer", "6 golfers": a count in the sport's words. */
function countOf(count: number, participant: SportNoun) {
  return formatParticipantCount(count, participant);
}

/** The error for a count outside its range, or one that is no whole number. */
function outOfRange(label: string, range: NumberRange) {
  return Number.isFinite(range.max)
    ? displayString('page.contests.rulesBetween', { label, min: range.min, max: range.max })
    : displayString('page.contests.rulesWholeNumber', { label, min: range.min });
}

/** The contest types the rules fields can edit: one arm each of the configuration request. */
export type EditableContestType = ContestConfigTemplateDto['contestType'];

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

/** The typed value as a whole number within the rule's range, or null. */
function parseWholeNumber(value: string, range: NumberRange) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= range.min && parsed <= range.max ? parsed : null;
}

/**
 * The rules the fields describe, every value set (#3162): the shape the API answers a template's
 * and a contest's rules in, without the scoring it carries (#3379), which the scoring fields set. The preview words it and the request sends it; nothing after the form
 * fills in a value the commissioner left out, because the form starts from the setup's own.
 */
export type ContestRulesDraft = ContestConfigTemplateDto['configuration'] extends infer Each
  ? Each extends unknown ? Omit<Each, 'scoring'> : never
  : never;

type RulesResult =
  | { configuration: ContestRulesDraft; error: null }
  | { configuration: null; error: string };

/**
 * Entries per member, the part of the rules every format shares: null sends unlimited (#2626).
 * Where the contest type fixes the limit (#2629) the form sends that limit, the API's.
 */
function withEntryLimit<T extends object>(values: ContestRulesValues, rules: T):
  | { configuration: T & { maxEntriesPerSquad: number | null }; error: null }
  | { configuration: null; error: string } {
  if (values.unlimitedEntries) {
    return { configuration: { ...rules, maxEntriesPerSquad: null }, error: null };
  }
  const maxEntriesPerSquad = parseWholeNumber(values.maxEntriesPerTeam, RULE_RANGES.maxEntriesPerSquad);
  if (maxEntriesPerSquad === null) {
    return { configuration: null, error: outOfRange(displayString('page.contests.rulesEntriesPerMember'), RULE_RANGES.maxEntriesPerSquad) };
  }
  return { configuration: { ...rules, maxEntriesPerSquad }, error: null };
}

/**
 * The tiered rules, against the event's picks-per-tier choices. An event whose tiers are not all
 * filled offers none, so there is no roster to check "Scores that count" against; the API checks
 * the tiers it has.
 */
function parseTieredRules(
  values: ContestRulesValues,
  choices: readonly TieredRosterChoiceDto[],
  participant: SportNoun,
  contestType: typeof ContestType.TIERED | typeof ContestType.CLUTCH_CARD,
): RulesResult {
  const ranges = RULE_RANGES[contestType];
  // The event's choices are the picks per tier its tiers take, in order; the last is the most.
  const picksPerTierRange = upTo(ranges.picksPerTier, choices.at(-1)?.picksPerTier);
  const picksPerTier = parseWholeNumber(values.picksPerTier, picksPerTierRange);
  const choice = choices.find((candidate) => candidate.picksPerTier === picksPerTier);
  if (picksPerTier === null || (choices.length > 0 && choice === undefined)) {
    return { configuration: null, error: outOfRange(displayString('page.contests.rulesPicksPerTier'), picksPerTierRange) };
  }
  const countedScores = parseWholeNumber(values.countedScores, upTo(ranges.countedScores, choice?.rosterSize));
  if (countedScores === null) {
    return {
      configuration: null,
      error: choice === undefined
        ? outOfRange(displayString('page.contests.rulesScoresThatCount'), ranges.countedScores)
        : displayString('page.contests.rulesCountPicked', { picks: countOf(choice.rosterSize, participant) }),
    };
  }
  return withEntryLimit(values, { contestType, picksPerTier, countedScores });
}

/** The budget rules (#93). The salary cap is the event's, so it is not part of them. */
function parseBudgetRules(values: ContestRulesValues, limits: ContestRulesLimitsDto | null, participant: SportNoun): RulesResult {
  const rosterSizeRange = upTo(RULE_RANGES.rosterSize, limits?.rosterSizeMax);
  const rosterSize = parseWholeNumber(values.rosterSize, rosterSizeRange);
  if (rosterSize === null) {
    return { configuration: null, error: outOfRange(perEntryLabel(participant), rosterSizeRange) };
  }
  const countedScores = parseWholeNumber(values.countedScores, upTo(RULE_RANGES.budgetCountedScores, rosterSize));
  if (countedScores === null) {
    return { configuration: null, error: displayString('page.contests.rulesCountPicked', { picks: countOf(rosterSize, participant) }) };
  }
  return withEntryLimit(values, { contestType: ContestType.BUDGET_PICK, rosterSize, countedScores });
}

/** The random-draw rules: how many participants the draw deals each entry, and the scores that count. */
function parseRandomDrawRules(values: ContestRulesValues, limits: ContestRulesLimitsDto | null, participant: SportNoun): RulesResult {
  const picksPerEntryRange = upTo(RULE_RANGES.picksPerEntry, limits?.picksPerEntryMax);
  const picksPerEntry = parseWholeNumber(values.picksPerEntry, picksPerEntryRange);
  if (picksPerEntry === null) {
    return { configuration: null, error: outOfRange(perEntryLabel(participant), picksPerEntryRange) };
  }
  const countedScores = parseWholeNumber(values.countedScores, upTo(RULE_RANGES.drawCountedScores, picksPerEntry));
  if (countedScores === null) {
    return { configuration: null, error: displayString('page.contests.rulesCountDealt', { picks: countOf(picksPerEntry, participant) }) };
  }
  return withEntryLimit(values, { contestType: ContestType.RANDOM_DRAW, picksPerEntry, countedScores });
}

/**
 * The pick'em rules (#716): the mode, straight up or confidence, and on a league whose feed sends
 * a weekly poll the top N a ranked pick'em narrows each week to (#2165), within the API's bound.
 * Against the spread is the scoring's pick basis (#2018), its template's.
 */
function parsePickEmRules(values: ContestRulesValues, limits: ContestRulesLimitsDto | null): RulesResult {
  const rankedTopNMax = limits?.rankedTopNMax ?? null;
  if (!values.pickEmRanked || rankedTopNMax === null) {
    return withEntryLimit(values, { contestType: ContestType.PICK_EM, mode: values.pickEmMode, rankedTopN: null });
  }
  const rankedTopNRange = upTo(RULE_RANGES.rankedTopN, rankedTopNMax);
  const rankedTopN = parseWholeNumber(values.pickEmRankedTopN, rankedTopNRange);
  if (rankedTopN === null) {
    return { configuration: null, error: outOfRange(displayString('page.contests.rankedInTheTop'), rankedTopNRange) };
  }
  return withEntryLimit(values, { contestType: ContestType.PICK_EM, mode: values.pickEmMode, rankedTopN });
}

/** The bracket rules (#721): the entry limit; the scoring is set apart. */
function parseBracketRules(values: ContestRulesValues): RulesResult {
  return withEntryLimit(values, { contestType: ContestType.BRACKET });
}

/** The survivor rules (#719): whether teams can be picked again once all are used (#787), the lives (#1754), and the entry limit. */
function parseSurvivorRules(values: ContestRulesValues): RulesResult {
  // The lives are the setup's until the commissioner changes them: none means no setup has filled the form.
  if (values.survivorLives === null) {
    return { configuration: null, error: displayString('page.contests.createChooseSetup') };
  }
  return withEntryLimit(values, {
    contestType: ContestType.SURVIVOR,
    reuseTeamsOnceAllUsed: values.survivorReuseTeams,
    lives: values.survivorLives,
  });
}

/**
 * The squares rules (#711): how many boxes an entry may claim. Its entry limit is the one the
 * contest type fixes (#2629), as the API answers it.
 */
function parseSquaresRules(values: ContestRulesValues, limits: ContestRulesLimitsDto | null): RulesResult {
  const maxSquaresPerEntryRange = upTo(RULE_RANGES.maxSquaresPerEntry, limits?.maxSquaresPerEntryMax);
  const maxSquaresPerEntry = parseWholeNumber(values.maxSquaresPerEntry, maxSquaresPerEntryRange);
  if (maxSquaresPerEntry === null) {
    return { configuration: null, error: outOfRange(displayString('page.contests.rulesBoxesPerEntry'), maxSquaresPerEntryRange) };
  }
  return withEntryLimit(values, { contestType: ContestType.SQUARES, maxSquaresPerEntry });
}

/**
 * The configuration the rules fields describe for a format, or the first thing wrong with them
 * in the words the form shows.
 */
export function parseContestRules(
  formValues: ContestRulesValues,
  contestType: EditableContestType,
  bounds: ContestRulesBounds,
  participant: SportNoun,
): RulesResult {
  // A contest type that fixes its entry limit (#2629) sends the API's fixed limit, whatever the hidden fields hold.
  const values = bounds.fixedEntryLimit === null
    ? formValues
    : { ...formValues, unlimitedEntries: false, maxEntriesPerTeam: String(bounds.fixedEntryLimit) };
  switch (contestType) {
    case ContestType.TIERED:
      return parseTieredRules(values, bounds.tieredRosterChoices, participant, ContestType.TIERED);
    case ContestType.BUDGET_PICK:
      return parseBudgetRules(values, bounds.limits, participant);
    case ContestType.RANDOM_DRAW:
      return parseRandomDrawRules(values, bounds.limits, participant);
    // A Clutch Card picks players by tier, as a tiered contest picks its field (#2030).
    case ContestType.CLUTCH_CARD:
      return parseTieredRules(values, bounds.tieredRosterChoices, clutchCardPick(), ContestType.CLUTCH_CARD);
    case ContestType.PICK_EM:
      return parsePickEmRules(values, bounds.limits);
    case ContestType.BRACKET:
      return parseBracketRules(values);
    case ContestType.SURVIVOR:
      return parseSurvivorRules(values);
    case ContestType.SQUARES:
      return parseSquaresRules(values, bounds.limits);
  }
}

/** What a Clutch Card picks (#2030): players, whatever the sport calls its competitors. */
export function clutchCardPick(): SportNoun {
  return { one: displayString('word.player', { count: 1 }), many: displayString('word.player', { count: 2 }) };
}

/** "Golfers per entry", "Horses per entry": the roster-size field's label, in the sport's words. */
export function perEntryLabel(participant: SportNoun) {
  return displayString('page.contests.rulesPerEntry', { participants: `${participant.many.charAt(0).toUpperCase()}${participant.many.slice(1)}` });
}

/**
 * The form's values for a saved configuration or a preset. Only its own format's fields change;
 * the other formats' keep what `current` holds.
 */
export function toContestRulesValues(
  configuration: ContestRulesDraft,
  current: ContestRulesValues = EMPTY_CONTEST_RULES,
): ContestRulesValues {
  // Only the rules fields: `current` may be a whole form's values.
  const rules: ContestRulesValues = {
    countedScores: current.countedScores,
    maxEntriesPerTeam: current.maxEntriesPerTeam,
    pickEmMode: current.pickEmMode,
    pickEmRanked: current.pickEmRanked,
    pickEmRankedTopN: current.pickEmRankedTopN,
    picksPerEntry: current.picksPerEntry,
    picksPerTier: current.picksPerTier,
    rosterSize: current.rosterSize,
    maxSquaresPerEntry: current.maxSquaresPerEntry,
    survivorLives: current.survivorLives,
    survivorReuseTeams: current.survivorReuseTeams,
    unlimitedEntries: current.unlimitedEntries,
  };
  const entryLimit = {
    maxEntriesPerTeam: configuration.maxEntriesPerSquad == null ? rules.maxEntriesPerTeam : String(configuration.maxEntriesPerSquad),
    unlimitedEntries: configuration.maxEntriesPerSquad == null,
  };
  switch (configuration.contestType) {
    case ContestType.TIERED:
    case ContestType.CLUTCH_CARD:
      return { ...rules, ...entryLimit, countedScores: String(configuration.countedScores), picksPerTier: String(configuration.picksPerTier) };
    case ContestType.BUDGET_PICK:
      return { ...rules, ...entryLimit, countedScores: String(configuration.countedScores), rosterSize: String(configuration.rosterSize) };
    case ContestType.RANDOM_DRAW:
      return { ...rules, ...entryLimit, countedScores: String(configuration.countedScores), picksPerEntry: String(configuration.picksPerEntry) };
    case ContestType.PICK_EM:
      return {
        ...rules,
        ...entryLimit,
        pickEmMode: configuration.mode,
        pickEmRanked: configuration.rankedTopN !== null,
        pickEmRankedTopN: configuration.rankedTopN === null ? rules.pickEmRankedTopN : String(configuration.rankedTopN),
      };
    case ContestType.BRACKET:
      return { ...rules, ...entryLimit };
    case ContestType.SURVIVOR:
      return { ...rules, ...entryLimit, survivorReuseTeams: configuration.reuseTeamsOnceAllUsed, survivorLives: configuration.lives };
    case ContestType.SQUARES:
      return { ...rules, ...entryLimit, maxSquaresPerEntry: String(configuration.maxSquaresPerEntry) };
  }
}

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
 * "Scores that count" follows picks per tier: a new picks-per-tier value resets it to the API's
 * default for the event's tiers. Returns null when there is nothing to reset to.
 */
export function defaultCountedScoresFor(picksPerTier: string, choices: readonly TieredRosterChoiceDto[]) {
  const choice = choiceFor(picksPerTier, choices);
  return choice === undefined ? null : String(choice.countedScoresDefault);
}

/** The roster a picks-per-tier value makes on the event's tiers, or null when it offers none. */
export function tieredRosterSizeFor(picksPerTier: string, choices: readonly TieredRosterChoiceDto[]) {
  return choiceFor(picksPerTier, choices)?.rosterSize ?? null;
}

/** The event's picks-per-tier choice a typed value names: the choices are the API's, so they are the range. */
function choiceFor(picksPerTier: string, choices: readonly TieredRosterChoiceDto[]) {
  const parsed = Number(picksPerTier);
  return choices.find((candidate) => candidate.picksPerTier === parsed);
}
