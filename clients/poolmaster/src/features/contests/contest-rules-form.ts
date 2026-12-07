import { displayString } from '@poolmaster/shared/display-strings';
import { PickEmMode, ContestType, type SportNoun, formatParticipantCount } from '@poolmaster/shared/domain';
import type { ContestConfigurationRequest } from '@poolmaster/shared/dto';
import { z } from 'zod';
import type { ContestRulesLimitsDto, TieredRosterChoiceDto } from '@/lib/api';

/**
 * What the API bounds the rules by (#2107): the template's or contest's limits, null until a
 * template is chosen, and the event's picks-per-tier choices, empty until its tiers are filled.
 * The form holds no bound of its own; without one it checks only for a whole number, and the
 * API checks the rest.
 */
export type ContestRulesBounds = {
  limits: ContestRulesLimitsDto | null;
  /** The entries-per-team limit the contest type fixes (#2629): the form shows no entry limit fields and sends none. Null: the commissioner sets it. */
  fixedEntryLimit: number | null;
  tieredRosterChoices: readonly TieredRosterChoiceDto[];
};

/** "golfer", "6 golfers": a count in the sport's words. */
function countOf(count: number, participant: SportNoun) {
  return formatParticipantCount(count, participant);
}

/** The error for a count above its bound, or one that is no whole number. */
function outOfRange(label: string, max: number | undefined) {
  return max === undefined ? displayString('page.contests.rulesWholeNumber', { label }) : displayString('page.contests.rulesBetween', { label, max });
}

/** The contest types the rules fields can edit: one arm each of the configuration request. */
export type EditableContestType = ContestConfigurationRequest['contestType'];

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
  /** How many weeks a survivor entry can lose before it is out (#1754); null keeps the API's default. */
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
  survivorLives: z.number().int().min(1).nullable(),
  survivorReuseTeams: z.boolean(),
  unlimitedEntries: z.boolean(),
} satisfies { [Field in keyof ContestRulesValues]: z.ZodType<ContestRulesValues[Field]> };

function parseWholeNumber(value: string) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : null;
}

type RulesResult =
  | { configuration: ContestConfigurationRequest; error: null }
  | { configuration: null; error: string };

/**
 * Entries per member, the part of the rules every format shares: null sends unlimited (#2626).
 * Where the contest type fixes the limit (#2629) the form sends none, and the API stores its own.
 */
function withEntryLimit<T extends object>(values: ContestRulesValues, rules: T):
  | { configuration: T & { maxEntriesPerSquad: number | null }; error: null }
  | { configuration: null; error: string } {
  if (values.unlimitedEntries) {
    return { configuration: { ...rules, maxEntriesPerSquad: null }, error: null };
  }
  const maxEntriesPerSquad = parseWholeNumber(values.maxEntriesPerTeam);
  if (maxEntriesPerSquad === null) {
    return { configuration: null, error: displayString('page.contests.rulesWholeNumber', { label: displayString('page.contests.rulesEntriesPerMember') }) };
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
  const picksPerTier = parseWholeNumber(values.picksPerTier);
  const choice = choices.find((candidate) => candidate.picksPerTier === picksPerTier);
  if (picksPerTier === null || (choices.length > 0 && choice === undefined)) {
    return { configuration: null, error: outOfRange(displayString('page.contests.rulesPicksPerTier'), choices.at(-1)?.picksPerTier) };
  }
  const countedScores = parseWholeNumber(values.countedScores);
  if (countedScores === null || (choice !== undefined && countedScores > choice.rosterSize)) {
    return {
      configuration: null,
      error: choice === undefined
        ? displayString('page.contests.rulesWholeNumber', { label: displayString('page.contests.rulesScoresThatCount') })
        : displayString('page.contests.rulesCountPicked', { picks: countOf(choice.rosterSize, participant) }),
    };
  }
  return withEntryLimit(values, { contestType, picksPerTier, countedScores });
}

/** The budget rules (#93). The salary cap is the event's, so it is not part of them. */
function parseBudgetRules(values: ContestRulesValues, limits: ContestRulesLimitsDto | null, participant: SportNoun): RulesResult {
  const rosterSize = parseWholeNumber(values.rosterSize);
  if (rosterSize === null || (limits !== null && rosterSize > limits.rosterSizeMax)) {
    return { configuration: null, error: outOfRange(perEntryLabel(participant), limits?.rosterSizeMax) };
  }
  const countedScores = parseWholeNumber(values.countedScores);
  if (countedScores === null || countedScores > rosterSize) {
    return { configuration: null, error: displayString('page.contests.rulesCountPicked', { picks: countOf(rosterSize, participant) }) };
  }
  return withEntryLimit(values, { contestType: ContestType.BUDGET_PICK, rosterSize, countedScores });
}

/** The random-draw rules: how many participants the draw deals each entry, and the scores that count. */
function parseRandomDrawRules(values: ContestRulesValues, limits: ContestRulesLimitsDto | null, participant: SportNoun): RulesResult {
  const picksPerEntry = parseWholeNumber(values.picksPerEntry);
  if (picksPerEntry === null || (limits !== null && picksPerEntry > limits.picksPerEntryMax)) {
    return { configuration: null, error: outOfRange(perEntryLabel(participant), limits?.picksPerEntryMax) };
  }
  const countedScores = parseWholeNumber(values.countedScores);
  if (countedScores === null || countedScores > picksPerEntry) {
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
  const rankedTopN = parseWholeNumber(values.pickEmRankedTopN);
  if (rankedTopN === null || rankedTopN > rankedTopNMax) {
    return { configuration: null, error: outOfRange('Ranked in the top', rankedTopNMax) };
  }
  return withEntryLimit(values, { contestType: ContestType.PICK_EM, mode: values.pickEmMode, rankedTopN });
}

/** The bracket rules (#721): the entry limit; the scoring is set apart. */
function parseBracketRules(values: ContestRulesValues): RulesResult {
  return withEntryLimit(values, { contestType: ContestType.BRACKET });
}

/** The survivor rules (#719): whether teams can be picked again once all are used (#787), the lives (#1754), and the entry limit. */
function parseSurvivorRules(values: ContestRulesValues): RulesResult {
  return withEntryLimit(values, {
    contestType: ContestType.SURVIVOR,
    reuseTeamsOnceAllUsed: values.survivorReuseTeams,
    ...(values.survivorLives === null ? {} : { lives: values.survivorLives }),
  });
}

/**
 * The squares rules (#711): how many boxes an entry may claim. Its entry limit is the one the
 * contest type fixes (#2629), sent as none.
 */
function parseSquaresRules(values: ContestRulesValues, limits: ContestRulesLimitsDto | null): RulesResult {
  const maxSquaresPerEntry = parseWholeNumber(values.maxSquaresPerEntry);
  if (maxSquaresPerEntry === null || (limits !== null && maxSquaresPerEntry > limits.maxSquaresPerEntryMax)) {
    return { configuration: null, error: outOfRange(displayString('page.contests.rulesBoxesPerEntry'), limits?.maxSquaresPerEntryMax) };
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
  // A contest type that fixes its entry limit (#2629) sends none: the API stores its own.
  const values = bounds.fixedEntryLimit === null ? formValues : { ...formValues, unlimitedEntries: true };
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
  configuration: ContestConfigurationRequest,
  current: ContestRulesValues = DEFAULT_CONTEST_RULES,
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
    maxEntriesPerTeam: configuration.maxEntriesPerSquad == null ? '1' : String(configuration.maxEntriesPerSquad),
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
        pickEmRanked: configuration.rankedTopN != null,
        pickEmRankedTopN: configuration.rankedTopN == null ? rules.pickEmRankedTopN : String(configuration.rankedTopN),
      };
    case ContestType.BRACKET:
      return { ...rules, ...entryLimit };
    case ContestType.SURVIVOR:
      return { ...rules, ...entryLimit, survivorReuseTeams: configuration.reuseTeamsOnceAllUsed ?? true, survivorLives: configuration.lives ?? null };
    case ContestType.SQUARES:
      return { ...rules, ...entryLimit, maxSquaresPerEntry: String(configuration.maxSquaresPerEntry) };
  }
}

/** Where the rules fields start before a preset or a saved contest fills them. */
export const DEFAULT_CONTEST_RULES: ContestRulesValues = {
  countedScores: '4',
  maxEntriesPerTeam: '1',
  pickEmMode: PickEmMode.STRAIGHT_UP,
  // Every game of the week until the commissioner narrows it to ranked games (#2165).
  pickEmRanked: false,
  pickEmRankedTopN: '',
  picksPerEntry: '4',
  picksPerTier: '1',
  rosterSize: '6',
  // A squares contest's preset holds 10 boxes per entry (design Q3.3).
  maxSquaresPerEntry: '10',
  // A survivor entry has the API's default lives until the commissioner chooses (#1754).
  survivorLives: null,
  // Teams can be picked again once all are used, in every sport (#787).
  survivorReuseTeams: true,
  unlimitedEntries: false,
};

/**
 * "Scores that count" follows picks per tier: a new picks-per-tier value resets it to the API's
 * default for the event's tiers. Returns null when there is nothing to reset to.
 */
export function defaultCountedScoresFor(picksPerTier: string, choices: readonly TieredRosterChoiceDto[]) {
  const parsed = parseWholeNumber(picksPerTier);
  const choice = choices.find((candidate) => candidate.picksPerTier === parsed);
  return choice === undefined ? null : String(choice.countedScoresDefault);
}

/** The roster a picks-per-tier value makes on the event's tiers, or null when it offers none. */
export function tieredRosterSizeFor(picksPerTier: string, choices: readonly TieredRosterChoiceDto[]) {
  const parsed = parseWholeNumber(picksPerTier);
  return choices.find((candidate) => candidate.picksPerTier === parsed)?.rosterSize ?? null;
}
