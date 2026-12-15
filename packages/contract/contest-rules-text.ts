/**
 * Contest rules in words: the names and sentences the web app shows and the emails send (#845),
 * from one place so the two never read differently. Every sentence is a display string
 * (`word.rules*`, #1962), read in the `locale` a caller passes: an email passes its recipient's,
 * and the web app passes none, which reads the app's language.
 */

import { displayString, enumLabel } from './display-strings/display-strings';
import { GamePickBasis, PickEmMode, ContestType, ScoringDefinition } from './enums';
import type { SportNoun } from './sport-vocabulary';

/**
 * The values of a contest's rules that its sentence words, by contest type. A caller hands over
 * the contest's or its setup's rules as the API answers them (or as the API stores them, for an
 * email): this names only what is worded, so both fit, and nothing here is a rule's definition.
 */
export type ContestRulesWords =
  | { contestType: typeof ContestType.TIERED; countedScores: number; picksPerTier: number }
  | { contestType: typeof ContestType.CLUTCH_CARD; countedScores: number; picksPerTier: number }
  | { contestType: typeof ContestType.BUDGET_PICK; countedScores: number; rosterSize: number }
  | { contestType: typeof ContestType.RANDOM_DRAW; countedScores: number; picksPerEntry: number }
  | PickEmRulesWords
  | { contestType: typeof ContestType.BRACKET }
  | SurvivorRulesWords
  | { contestType: typeof ContestType.SQUARES; maxSquaresPerEntry: number };

/** A pick'em's rules as its sentence words them. */
interface PickEmRulesWords {
  contestType: typeof ContestType.PICK_EM;
  mode: PickEmMode;
  rankedTopN: number | null;
}

/** A survivor's rules as its sentence words them. */
interface SurvivorRulesWords {
  contestType: typeof ContestType.SURVIVOR;
  lives: number;
  reuseTeamsOnceAllUsed: boolean;
}

/** A pick'em's scoring settings as its sentence words them: what a correct pick scores and names. */
interface CorrectPickWords {
  pointsPerWin: number;
  pickBasis: GamePickBasis;
}

/**
 * A contest's scoring as its rules sentence reads it: the definition, and a pick'em's correct-pick
 * settings. Every other definition's settings are worded elsewhere, so they are not named.
 */
export type ContestScoringWords =
  | { scoringDefinition: typeof ScoringDefinition.CORRECT_PICK; settings: CorrectPickWords | null }
  | { scoringDefinition: Exclude<ScoringDefinition, typeof ScoringDefinition.CORRECT_PICK> };

/** Knockout round-points settings as their sentence words them. */
export interface KnockoutRoundPointsWords {
  pointsPerWin: number;
  roundMultiplier: number;
  upsetBonusPerSeed: number;
}

/**
 * A contest's tiers as its rules sentence words them (#3162): how many tiers its pick set has (0
 * while it has none, and for a contest that does not pick by tier) and the roster they make at its
 * picks per tier, null when there is none to tell. The API answers both.
 */
export interface ContestTierCounts {
  tierCount: number;
  rosterSize: number | null;
}

/**
 * Money as budget contests show it (#93): whole dollars, grouped, such as "$50,000". Prices and
 * salary caps are whole dollars; cents appear only if a value carries them.
 */
const DOLLARS = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 2,
  minimumFractionDigits: 0,
});

/** A dollar amount as members read it. */
export function formatDollars(value: number) {
  return DOLLARS.format(value);
}

/** The name a commissioner and a member read for each way of picking: its display string. */
export function formatContestTypeName(contestType: ContestType, locale?: string | null) {
  return enumLabel('ContestType', contestType, localeOption(locale));
}

/** A pick'em mode's name as members read it: whether an entry also ranks its picks by confidence. */
export function formatPickEmModeName(mode: PickEmMode, locale?: string | null) {
  return enumLabel('PickEmMode', mode, localeOption(locale));
}

/** `enumLabel`'s options for a reader's locale; none reads the app's language. */
function localeOption(locale: string | null | undefined) {
  return locale ? { locale } : undefined;
}

/**
 * A pick'em contest's name for how it plays: "Straight up", "Confidence, against the spread" (#720),
 * or "Straight up, Top 25 games" for a ranked pick'em (#2165).
 */
export function formatPickEmRulesName(
  { mode, againstTheSpread, rankedTopN }: { mode: PickEmMode; againstTheSpread: boolean; rankedTopN: number | null },
  locale?: string | null,
) {
  const modeName = formatPickEmModeName(mode, locale);
  const name = againstTheSpread ? displayString('word.rulesPickEmAgainstTheSpread', { mode: modeName }, locale) : modeName;
  return rankedTopN === null ? name : displayString('word.rulesPickEmRanked', { name, n: rankedTopN }, locale);
}

/** What a ranked pick'em's top N does to each week (#2165), as a sentence; empty with none. */
export function describeRankedTopN(rankedTopN: number | null, locale?: string | null) {
  return rankedTopN === null ? '' : displayString('word.rulesRankedTopN', { n: rankedTopN }, locale);
}

/** The sentences of a rules summary, one after the other; an empty one is left out. */
function sentences(parts: readonly string[], locale: string | null | undefined) {
  return parts.filter((part) => part !== '').reduce((first, second) => displayString('word.rulesSentences', { first, second }, locale));
}

/** "1 horse", "6 horses": a count of the event's participants, in its sport's words. */
export function formatParticipantCount(count: number, participant: SportNoun, locale?: string | null) {
  return displayString('word.rulesParticipantCount', { count, participant: count === 1 ? participant.one : participant.many }, locale);
}

type TieredRules = Extract<ContestRulesWords, { contestType: typeof ContestType.TIERED }>;
type BudgetRules = Extract<ContestRulesWords, { contestType: typeof ContestType.BUDGET_PICK }>;
type ClutchCardRules = Extract<ContestRulesWords, { contestType: typeof ContestType.CLUTCH_CARD }>;
type RandomDrawRules = Extract<ContestRulesWords, { contestType: typeof ContestType.RANDOM_DRAW }>;

/** "Every score counts.", "The best score counts." or "The best 4 scores count." */
function formatCountedScores(countedScores: number, rosterSize: number | null, locale: string | null | undefined) {
  return rosterSize !== null && countedScores >= rosterSize
    ? displayString('word.rulesEveryScoreCounts', undefined, locale)
    : displayString('word.rulesBestScoresCount', { count: countedScores }, locale);
}

function formatTieredRules({ countedScores, picksPerTier }: TieredRules, { tierCount, rosterSize }: ContestTierCounts, participant: SportNoun, locale: string | null | undefined) {
  const picks = formatParticipantCount(picksPerTier, participant, locale);
  const pick = tierCount === 0
    ? displayString('word.rulesTieredEachTier', { picks }, locale)
    : tierCount === 1
      ? displayString('word.rulesTieredOneTier', { picks }, locale)
      : displayString('word.rulesTieredTiers', { picks, tiers: tierCount }, locale);
  return sentences([pick, formatCountedScores(countedScores, rosterSize, locale)], locale);
}

/**
 * A Clutch Card's rules (#2030): tiered rules over the event's player tier set, whose members are
 * players whatever the sport calls its competitors, so it words them as players.
 */
function formatClutchCardRules({ countedScores, picksPerTier }: ClutchCardRules, tiers: ContestTierCounts, locale: string | null | undefined) {
  const player = { one: displayString('word.player', { count: 1 }, locale), many: displayString('word.player', { count: 2 }, locale) };
  return formatTieredRules({ contestType: ContestType.TIERED, countedScores, picksPerTier }, tiers, player, locale);
}

function formatBudgetRules({ countedScores, rosterSize }: BudgetRules, salaryCap: number | null, participant: SportNoun, locale: string | null | undefined) {
  const picks = formatParticipantCount(rosterSize, participant, locale);
  const pick = salaryCap === null
    ? displayString('word.rulesBudget', { picks }, locale)
    : displayString('word.rulesBudgetCap', { picks, cap: formatDollars(salaryCap) }, locale);
  return sentences([pick, formatCountedScores(countedScores, rosterSize, locale)], locale);
}

function formatRandomDrawRules({ countedScores, picksPerEntry }: RandomDrawRules, participant: SportNoun, locale: string | null | undefined) {
  return sentences([
    displayString('word.rulesRandomDraw', { picks: formatParticipantCount(picksPerEntry, participant, locale) }, locale),
    formatCountedScores(countedScores, picksPerEntry, locale),
  ], locale);
}

/** A pick'em contest's rules: the winner of every game and, in confidence mode, a rank for each. */
export function describePickEmMode(mode: PickEmMode, locale?: string | null) {
  return mode === PickEmMode.CONFIDENCE
    ? displayString('word.rulesPickEmConfidence', undefined, locale)
    : displayString('word.rulesPickEm', undefined, locale);
}

/**
 * What a pick'em's correct pick scores (#2452): its points, times the pick's confidence in a
 * confidence pool.
 */
function describeCorrectPickPoints(mode: PickEmMode, pointsPerWin: number, locale: string | null | undefined) {
  if (mode === PickEmMode.CONFIDENCE) {
    return pointsPerWin === 1
      ? displayString('word.rulesCorrectPickConfidence', undefined, locale)
      : displayString('word.rulesCorrectPickConfidenceTimes', { points: pointsPerWin }, locale);
  }
  return displayString('word.rulesCorrectPick', { count: pointsPerWin }, locale);
}

/** A pick'em's rules with the settings of its scoring (#2018, #2452): what its sentence words. */
type PickEmRulesToWord = PickEmRulesWords & CorrectPickWords;

/**
 * The rules `formatContestRules` words: a contest's rules, a pick'em's with its scoring settings,
 * since its sentence says what a pick names and scores.
 */
type ContestRulesToWord = Exclude<ContestRulesWords, PickEmRulesWords> | PickEmRulesToWord;

/**
 * A contest's rules paired with its scoring, as the API sends them side by side (the contest's or
 * its setup's): a pick'em's rules take its correct-pick settings. A pick'em always scores correct
 * picks with settings (the contest's scoring is copied from its setup, #2018), so any other pairing
 * is an answer the model forbids and throws rather than reading as a default.
 */
function rulesToWord(rules: ContestRulesWords, scoring: ContestScoringWords): ContestRulesToWord {
  if (rules.contestType !== ContestType.PICK_EM) return rules;
  if (scoring.scoringDefinition !== ScoringDefinition.CORRECT_PICK || scoring.settings === null) {
    throw new Error(`A pick'em's rules came with ${scoring.scoringDefinition} scoring and no correct-pick settings`);
  }
  return { ...rules, ...scoring.settings };
}

/**
 * A pick'em contest's rules: the winner of every game, or the team that covers when its pick basis
 * is against the spread (#720, #2018), what a correct pick scores (#2452), and its ranked top N
 * (#2165). Every value is the contest's or its setup's, as the API sends it: this words them and
 * decides none.
 */
function describePickEmRules({ mode, rankedTopN, pickBasis, pointsPerWin }: PickEmRulesToWord, locale: string | null | undefined) {
  const pick = pickBasis === GamePickBasis.STRAIGHT_UP
    ? describePickEmMode(mode, locale)
    : mode === PickEmMode.CONFIDENCE
      ? displayString('word.rulesAgainstTheSpreadConfidence', undefined, locale)
      : displayString('word.rulesAgainstTheSpread', undefined, locale);
  return sentences([
    pick,
    describeCorrectPickPoints(mode, pointsPerWin, locale),
    describeRankedTopN(rankedTopN, locale),
  ], locale);
}

/**
 * A survivor contest's rules (#719): one winner a week, each team once, or each usable again once
 * all are used (#787), then what a loss costs: with two lives (#1754) the first costs a life and
 * the second puts the entry out. Both values are the contest's own, as the API sends them (#3162):
 * this words them and decides neither.
 */
export function describeSurvivorRules({ lives, reuseTeamsOnceAllUsed }: Pick<SurvivorRulesWords, 'lives' | 'reuseTeamsOnceAllUsed'>, locale?: string | null) {
  const pick = reuseTeamsOnceAllUsed
    ? displayString('word.rulesSurvivorPickOnceUntilAllPicked', undefined, locale)
    : displayString('word.rulesSurvivorPickOnce', undefined, locale);
  const losing = lives > 1
    ? displayString('word.rulesSurvivorTwoLives', undefined, locale)
    : displayString('word.rulesSurvivorOneLife', undefined, locale);
  return sentences([pick, losing], locale);
}

/** A squares contest's rules (#711) as a sentence, with when its numbers are drawn (#1760). */
export function describeSquaresRules(maxSquaresPerEntry: number, locale?: string | null) {
  return displayString('word.rulesSquares', { count: maxSquaresPerEntry }, locale);
}

/** A round of a knockout event by its number, in the event's words: "Sweet 16", "Divisional Round". */
export type RoundName = (roundNumber: number) => string;

/** A bracket contest's rules (#721): every game picked to the final before the first game. */
export function describeBracketRules(locale?: string | null) {
  return displayString('word.rulesBracket', undefined, locale);
}

/**
 * A contest's rules as one plain sentence, such as "Pick 1 golfer from each of 6 tiers. The best
 * 4 scores count." Keyed by contest type, so each new way of picking adds its own arm here.
 * `tiers` are the contest's (`ContestTierCounts`, as the API answers them): an event with no tiers
 * yet still reads sensibly, and every score counts where the scores that count fill the roster. `participant` is
 * what the event's sport calls a competitor. `salaryCap` is the event's too, named in a budget
 * sentence when it is known. `scoring` is the contest's or its setup's, as the API sends it beside
 * the rules: a pick'em's sentence says what a pick names and scores from its settings (#2018,
 * #2452). `locale` is the reader's (#1962); none reads the app's language.
 */
export function formatContestRules(
  rules: ContestRulesWords,
  scoring: ContestScoringWords,
  tiers: ContestTierCounts,
  participant: SportNoun,
  salaryCap: number | null,
  locale?: string | null,
) {
  const configuration = rulesToWord(rules, scoring);
  switch (configuration.contestType) {
    case ContestType.TIERED:
      return formatTieredRules(configuration, tiers, participant, locale);
    case ContestType.BUDGET_PICK:
      return formatBudgetRules(configuration, salaryCap, participant, locale);
    case ContestType.RANDOM_DRAW:
      return formatRandomDrawRules(configuration, participant, locale);
    case ContestType.CLUTCH_CARD:
      return formatClutchCardRules(configuration, tiers, locale);
    case ContestType.PICK_EM:
      return describePickEmRules(configuration, locale);
    case ContestType.BRACKET:
      return describeBracketRules(locale);
    case ContestType.SURVIVOR:
      return describeSurvivorRules(configuration, locale);
    case ContestType.SQUARES:
      return describeSquaresRules(configuration.maxSquaresPerEntry, locale);
  }
}

/**
 * How a knockout round-points contest scores, as members read it (#699, #2018): what a win in the
 * first round scores and how it grows each round, that a bye counts as a win (#2170) where the
 * contest scores the teams an entry holds, as the API says, and the upset bonus.
 */
export function describeKnockoutRoundPoints(settings: KnockoutRoundPointsWords, byeCountsAsWin: boolean, locale?: string | null) {
  const count = settings.pointsPerWin;
  const perRound = settings.roundMultiplier === 1
    ? displayString('word.rulesRoundWinSame', { count }, locale)
    : settings.roundMultiplier === 2
      ? displayString('word.rulesRoundWinDoubled', { count }, locale)
      : displayString('word.rulesRoundWinMultiplied', { count, multiplier: settings.roundMultiplier }, locale);
  const upset = settings.upsetBonusPerSeed === 0
    ? ''
    : settings.upsetBonusPerSeed === 1
      ? displayString('word.rulesUpsetBonus', undefined, locale)
      : displayString('word.rulesUpsetBonusTimes', { bonus: settings.upsetBonusPerSeed }, locale);
  return sentences([
    perRound,
    byeCountsAsWin ? displayString('word.rulesByeCountsAsWin', undefined, locale) : '',
    upset,
  ], locale);
}

/** How many entries a team may make: a number, or "No limit" when the contest sets none. */
export function formatEntriesPerTeam(maxEntriesPerSquad: number | null | undefined, locale?: string | null) {
  return maxEntriesPerSquad == null ? displayString('word.rulesNoEntryLimit', undefined, locale) : String(maxEntriesPerSquad);
}

/** "1 entry per member", "3 entries per member" or "No limit on entries per member", for a sentence. */
export function formatEntriesPerTeamSentence(maxEntriesPerSquad: number | null | undefined, locale?: string | null) {
  return maxEntriesPerSquad == null
    ? displayString('word.rulesNoEntryLimitPerMember', undefined, locale)
    : displayString('word.rulesEntriesPerMember', { count: maxEntriesPerSquad }, locale);
}

/** "-3.5", "+7", or "PK" for a pick'em line: a spread as a sportsbook prints it. */
export function formatSpread(spread: number): string {
  if (spread === 0) {
    return displayString('word.spreadPickEm');
  }
  return spread > 0 ? `+${String(spread)}` : String(spread);
}
