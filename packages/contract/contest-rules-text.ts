/**
 * Contest rules in words: the names and sentences the web app shows and the emails send (#845),
 * from one place so the two never read differently. Every sentence is a display string
 * (`word.rules*`, #1962), read in the `locale` a caller passes: an email passes its recipient's,
 * and the web app passes none, which reads the app's language.
 */

import { displayString, enumLabel, type DisplayStringKey } from './display-strings/display-strings';
import { GamePickBasis, PickEmMode, ContestType, PeriodUnit, ScoringDefinition } from './enums';
import type { SportNoun } from './sport-vocabulary';

/**
 * The values of a contest's rules that its sentence words, by contest type, with a pick'em's
 * scoring, which its sentence words too (#2018, #2452). A caller hands over the contest's or its
 * setup's configuration as the API answers it, one value typed by contest type (#3379): this names
 * only what is worded, so both fit, and nothing here is a rule's definition.
 */
export type ContestRulesWords =
  | { contestType: typeof ContestType.TIERED; countedScores: number; picksPerTier: number; scoring: RosterScoringWords }
  | { contestType: typeof ContestType.CLUTCH_CARD; countedScores: number; picksPerTier: number; scoring: RosterScoringWords }
  | { contestType: typeof ContestType.BUDGET_PICK; countedScores: number; rosterSize: number; scoring: RosterScoringWords }
  | { contestType: typeof ContestType.RANDOM_DRAW; countedScores: number; picksPerEntry: number; scoring: RosterScoringWords }
  | PickEmRulesWords
  | { contestType: typeof ContestType.BRACKET }
  | SurvivorRulesWords
  | { contestType: typeof ContestType.SQUARES; maxSquaresPerEntry: number };

/** A roster contest's scoring as its sentence words it: a stroke-play one's penalty for a round not played (#4623). */
export type RosterScoringWords =
  | { scoringDefinition: typeof ScoringDefinition.STROKES_TO_PAR_TOTAL; settings: { unplayedRoundToPar: number } }
  | { scoringDefinition: Exclude<ScoringDefinition, typeof ScoringDefinition.STROKES_TO_PAR_TOTAL> };

/**
 * What the games a contest covers are like (#4623), as the API answers it from the slots it
 * covers (`ContestGamesDto`): whether one can finish level, and what they are played in.
 */
export interface ContestGamesWords {
  canEndTied: boolean;
  periods: { unit: PeriodUnit; count: number } | null;
}

/** A pick'em's rules and scoring as its sentence words them. */
interface PickEmRulesWords {
  contestType: typeof ContestType.PICK_EM;
  mode: PickEmMode;
  rankedTopN: number | null;
  scoring: { scoringDefinition: typeof ScoringDefinition.CORRECT_PICK; settings: CorrectPickWords };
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

/** Knockout round-points settings as their sentence words them. */
export interface KnockoutRoundPointsWords {
  pointsPerWin: number;
  roundMultiplier: number;
  upsetBonusPerSeed: number;
  /** What a win before the knockout rounds scores (#2971); null or left out when it scores nothing. */
  nonKnockoutPointsPerWin?: number | null;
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

/**
 * What a round not played adds in a stroke-play contest (#4623), from its scoring's own setting;
 * empty for any other scoring.
 */
function describeUnplayedRound(scoring: RosterScoringWords, participant: SportNoun, locale: string | null | undefined) {
  if (scoring.scoringDefinition !== ScoringDefinition.STROKES_TO_PAR_TOTAL) return '';
  const { unplayedRoundToPar } = scoring.settings;
  return unplayedRoundToPar === 0
    ? displayString('word.rulesUnplayedRoundEven', { participant: participant.one }, locale)
    : displayString('word.rulesUnplayedRound', { participant: participant.one, over: unplayedRoundToPar }, locale);
}

function formatTieredRules({ countedScores, picksPerTier, scoring }: TieredRules, { tierCount, rosterSize }: ContestTierCounts, participant: SportNoun, locale: string | null | undefined) {
  const picks = formatParticipantCount(picksPerTier, participant, locale);
  const pick = tierCount === 0
    ? displayString('word.rulesTieredEachTier', { picks }, locale)
    : tierCount === 1
      ? displayString('word.rulesTieredOneTier', { picks }, locale)
      : displayString('word.rulesTieredTiers', { picks, tiers: tierCount }, locale);
  return sentences([pick, formatCountedScores(countedScores, rosterSize, locale), describeUnplayedRound(scoring, participant, locale)], locale);
}

/**
 * A Clutch Card's rules (#2030): tiered rules over the event's player tier set, whose members are
 * players whatever the sport calls its competitors, so it words them as players.
 */
function formatClutchCardRules({ countedScores, picksPerTier, scoring }: ClutchCardRules, tiers: ContestTierCounts, locale: string | null | undefined) {
  const player = { one: displayString('word.player', { count: 1 }, locale), many: displayString('word.player', { count: 2 }, locale) };
  return formatTieredRules({ contestType: ContestType.TIERED, countedScores, picksPerTier, scoring }, tiers, player, locale);
}

function formatBudgetRules({ countedScores, rosterSize, scoring }: BudgetRules, salaryCap: number | null, participant: SportNoun, locale: string | null | undefined) {
  const picks = formatParticipantCount(rosterSize, participant, locale);
  const pick = salaryCap === null
    ? displayString('word.rulesBudget', { picks }, locale)
    : displayString('word.rulesBudgetCap', { picks, cap: formatDollars(salaryCap) }, locale);
  return sentences([pick, formatCountedScores(countedScores, rosterSize, locale), describeUnplayedRound(scoring, participant, locale)], locale);
}

function formatRandomDrawRules({ countedScores, picksPerEntry, scoring }: RandomDrawRules, participant: SportNoun, locale: string | null | undefined) {
  return sentences([
    displayString('word.rulesRandomDraw', { picks: formatParticipantCount(picksPerEntry, participant, locale) }, locale),
    formatCountedScores(countedScores, picksPerEntry, locale),
    describeUnplayedRound(scoring, participant, locale),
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

/**
 * A pick'em contest's rules: the winner of every game, or the team that covers when its pick basis
 * is against the spread (#720, #2018), what a correct pick scores (#2452), and its ranked top N
 * (#2165). Where a game it covers can finish level, a straight-up one says that such a game scores
 * for nobody (#4623); against the spread a level game still has a side that covers. Every value is
 * the contest's or its setup's, as the API sends it: this words them and decides none.
 */
function describePickEmRules({ mode, rankedTopN, scoring: { settings: { pickBasis, pointsPerWin } } }: PickEmRulesWords, { canEndTied }: Pick<ContestGamesWords, 'canEndTied'>, locale: string | null | undefined) {
  const pick = pickBasis === GamePickBasis.STRAIGHT_UP
    ? describePickEmMode(mode, locale)
    : mode === PickEmMode.CONFIDENCE
      ? displayString('word.rulesAgainstTheSpreadConfidence', undefined, locale)
      : displayString('word.rulesAgainstTheSpread', undefined, locale);
  return sentences([
    pick,
    describeCorrectPickPoints(mode, pointsPerWin, locale),
    canEndTied && pickBasis === GamePickBasis.STRAIGHT_UP ? displayString('word.rulesPickEmTied', undefined, locale) : '',
    describeRankedTopN(rankedTopN, locale),
  ], locale);
}

/**
 * A survivor contest's rules (#719): one winner a week, each team once, or each usable again once
 * all are used (#787), then what a loss costs: with two lives (#1754) the first costs a life and
 * the second puts the entry out, and how the contest ends (#4625). Both values are the contest's
 * own, as the API sends them (#3162): this words them and decides neither.
 */
export function describeSurvivorRules({ lives, reuseTeamsOnceAllUsed }: Pick<SurvivorRulesWords, 'lives' | 'reuseTeamsOnceAllUsed'>, locale?: string | null) {
  const pick = reuseTeamsOnceAllUsed
    ? displayString('word.rulesSurvivorPickOnceUntilAllPicked', undefined, locale)
    : displayString('word.rulesSurvivorPickOnce', undefined, locale);
  const losing = lives > 1
    ? displayString('word.rulesSurvivorTwoLives', undefined, locale)
    : displayString('word.rulesSurvivorOneLife', undefined, locale);
  return sentences([pick, losing, displayString('word.rulesSurvivorEnd', undefined, locale)], locale);
}

/** When a box wins before the final score, by what the game is played in (#4623). */
const SQUARES_MOMENTS: Readonly<Record<PeriodUnit, DisplayStringKey>> = {
  QUARTER: 'word.rulesSquaresMomentsQuarter',
  HALF: 'word.rulesSquaresMomentsHalf',
  PERIOD: 'word.rulesSquaresMomentsPeriod',
  INNING: 'word.rulesSquaresMomentsInning',
  HOLE: 'word.rulesSquaresMomentsHole',
};

/**
 * A squares contest's rules (#711) as sentences, with when its numbers are drawn (#1760) and when a
 * box wins: at the end of each of its game's own periods but the last (#4623), then the final score.
 */
export function describeSquaresRules(maxSquaresPerEntry: number, periods: ContestGamesWords['periods'], locale?: string | null) {
  const moments = displayString(SQUARES_MOMENTS[periods?.unit ?? PeriodUnit.PERIOD], undefined, locale);
  return displayString('word.rulesSquares', { count: maxSquaresPerEntry, moments }, locale);
}

/** A round of a knockout event by its number, in the event's words: "Sweet 16", "Divisional Round". */
export type RoundName = (roundNumber: number) => string;

/** A bracket contest's rules (#721): every winner picked to the final before play starts. */
export function describeBracketRules(locale?: string | null) {
  return displayString('word.rulesBracket', undefined, locale);
}

/**
 * A contest's rules as one plain sentence, such as "Pick 1 golfer from each of 6 tiers. The best
 * 4 scores count." Keyed by contest type, so each new way of picking adds its own arm here.
 * `tiers` are the contest's (`ContestTierCounts`, as the API answers them): an event with no tiers
 * yet still reads sensibly, and every score counts where the scores that count fill the roster. `participant` is
 * what the event's sport calls a competitor. `salaryCap` is the event's too, named in a budget
 * sentence when it is known. `games` are what the contest's games are like, as the API answers them
 * (#4623). A pick'em's `configuration` carries its scoring, whose settings say
 * what a pick names and scores (#2018, #2452, #3379). `locale` is the reader's (#1962); none
 * reads the app's language.
 */
export function formatContestRules(
  configuration: ContestRulesWords,
  tiers: ContestTierCounts,
  participant: SportNoun,
  salaryCap: number | null,
  games: ContestGamesWords,
  locale?: string | null,
) {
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
      return describePickEmRules(configuration, games, locale);
    case ContestType.BRACKET:
      return describeBracketRules(locale);
    case ContestType.SURVIVOR:
      return describeSurvivorRules(configuration, locale);
    case ContestType.SQUARES:
      return describeSquaresRules(configuration.maxSquaresPerEntry, games.periods, locale);
  }
}

/**
 * How a knockout round-points contest scores, as members read it (#699, #2018): what a win in the
 * first round scores and how it grows each round, what a win before the knockout rounds scores
 * where the contest scores those (#2971), that a bye counts as a win (#2170) where the
 * contest scores the teams an entry holds, as the API says, and the upset bonus.
 */
export function describeKnockoutRoundPoints(settings: KnockoutRoundPointsWords, byeCountsAsWin: boolean, locale?: string | null) {
  const count = settings.pointsPerWin;
  // Where wins before the knockout rounds score too, each sentence says which wins it means.
  const before = settings.nonKnockoutPointsPerWin ?? null;
  const words = before === null
    ? { same: 'word.rulesRoundWinSame', doubled: 'word.rulesRoundWinDoubled', multiplied: 'word.rulesRoundWinMultiplied' } as const
    : { same: 'word.rulesKnockoutWinSame', doubled: 'word.rulesKnockoutWinDoubled', multiplied: 'word.rulesKnockoutWinMultiplied' } as const;
  const perRound = settings.roundMultiplier === 1
    ? displayString(words.same, { count }, locale)
    : settings.roundMultiplier === 2
      ? displayString(words.doubled, { count }, locale)
      : displayString(words.multiplied, { count, multiplier: settings.roundMultiplier }, locale);
  const upset = settings.upsetBonusPerSeed === 0
    ? ''
    : settings.upsetBonusPerSeed === 1
      ? displayString('word.rulesUpsetBonus', undefined, locale)
      : displayString('word.rulesUpsetBonusTimes', { bonus: settings.upsetBonusPerSeed }, locale);
  return sentences([
    before === null ? '' : displayString('word.rulesWinBeforeKnockout', { count: before }, locale),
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
