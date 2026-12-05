/**
 * Contest rules in words: the names and sentences the web app shows and the emails send (#845),
 * from one place so the two never read differently.
 */

import { enumLabel } from '../display-strings/display-strings';
import { SURVIVOR_LIVES_DEFAULT, type ContestRules } from './contest-rules';
import { isPickEmScoring, type ContestScoring, type CorrectPickSettings, type KnockoutRoundPointsSettings } from './contest-scoring';
import { isPredictionContestType } from './contest-validity';
import { GamePickBasis, PickEmMode, ContestType } from './enums';
import type { SportNoun } from './sports';
import { getTieredRosterSize } from './tiered-roster';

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
export function formatContestTypeName(contestType: ContestType) {
  return enumLabel('ContestType', contestType);
}

/** What each pick'em mode is called: whether an entry also ranks its picks by confidence. */
const PICK_EM_MODE_NAMES: Record<PickEmMode, string> = {
  STRAIGHT_UP: 'Straight up',
  CONFIDENCE: 'Confidence',
};

/** A pick'em mode's name as members read it. */
export function formatPickEmModeName(mode: PickEmMode) {
  return PICK_EM_MODE_NAMES[mode];
}

/**
 * A pick'em contest's name for how it plays: "Straight up", "Confidence, against the spread" (#720),
 * or "Straight up, Top 25 games" for a ranked pick'em (#2165).
 */
export function formatPickEmRulesName({ mode, againstTheSpread, rankedTopN }: { mode: PickEmMode; againstTheSpread: boolean; rankedTopN: number | null }) {
  const name = againstTheSpread ? `${formatPickEmModeName(mode)}, against the spread` : formatPickEmModeName(mode);
  return rankedTopN === null ? name : `${name}, Top ${rankedTopN} games`;
}

/** What a ranked pick'em's top N does to each week (#2165), as a sentence; empty with none. */
export function describeRankedTopN(rankedTopN: number | null) {
  return rankedTopN === null
    ? ''
    : `Each week counts only the games with a team ranked in the top ${rankedTopN} of that week’s poll. The week’s games are set when its poll comes out.`;
}

/** "1 golfer", "6 golfers": a count with its noun. */
export function pluralize(count: number, singular: string, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

/** "1 horse", "6 horses": a count of the event's participants, in its sport's words. */
export function countParticipants(count: number, participant: SportNoun) {
  return pluralize(count, participant.one, participant.many);
}

type TieredRules = Extract<ContestRules, { contestType: typeof ContestType.TIERED }>;
type BudgetRules = Extract<ContestRules, { contestType: typeof ContestType.BUDGET_PICK }>;
type ClutchCardRules = Extract<ContestRules, { contestType: typeof ContestType.CLUTCH_CARD }>;
type RandomDrawRules = Extract<ContestRules, { contestType: typeof ContestType.RANDOM_DRAW }>;

/** "Every score counts.", "The best score counts." or "The best 4 scores count." */
function formatCountedScores(countedScores: number, rosterSize: number | null) {
  return rosterSize !== null && countedScores >= rosterSize
    ? 'Every score counts.'
    : countedScores === 1
      ? 'The best score counts.'
      : `The best ${countedScores} scores count.`;
}

function formatTieredRules({ countedScores, picksPerTier }: TieredRules, tierCount: number, participant: SportNoun) {
  const golfers = countParticipants(picksPerTier, participant);
  const pick = tierCount === 0
    ? `Pick ${golfers} from each of the event's tiers.`
    : tierCount === 1
      ? `Pick ${golfers} from the event's one tier.`
      : `Pick ${golfers} from each of ${tierCount} tiers.`;
  const rosterSize = tierCount > 0 ? getTieredRosterSize(tierCount, picksPerTier) : null;
  return `${pick} ${formatCountedScores(countedScores, rosterSize)}`;
}

/**
 * A Clutch Card's rules (#2030): tiered rules over the event's player tier set, whose members are
 * players whatever the sport calls its competitors, so it words them as players.
 */
function formatClutchCardRules({ countedScores, picksPerTier }: ClutchCardRules, tierCount: number) {
  return formatTieredRules({ contestType: ContestType.TIERED, countedScores, picksPerTier }, tierCount, { one: 'player', many: 'players' });
}

function formatBudgetRules({ countedScores, rosterSize }: BudgetRules, salaryCap: number | null, participant: SportNoun) {
  const cap = salaryCap === null ? 'the salary cap' : `the ${formatDollars(salaryCap)} salary cap`;
  return `Pick ${countParticipants(rosterSize, participant)} whose prices fit under ${cap}. ${formatCountedScores(countedScores, rosterSize)}`;
}

function formatRandomDrawRules({ countedScores, picksPerEntry }: RandomDrawRules, participant: SportNoun) {
  return `The draw deals each entry ${countParticipants(picksPerEntry, participant)} at random. ${formatCountedScores(countedScores, picksPerEntry)}`;
}

/** A pick'em contest's rules: the winner of every game and, in confidence mode, a rank for each. */
export function describePickEmMode(mode: PickEmMode) {
  return mode === PickEmMode.CONFIDENCE
    ? 'Pick the winner of every game, then rank each week’s picks by confidence.'
    : 'Pick the winner of every game.';
}

/**
 * What a pick'em's correct pick scores (#2452): its points, times the pick's confidence in a
 * confidence pool.
 */
function describeCorrectPickPoints(mode: PickEmMode, pointsPerWin: number) {
  if (mode === PickEmMode.CONFIDENCE) {
    return pointsPerWin === 1
      ? 'A correct pick scores its confidence rank in points.'
      : `A correct pick scores ${pointsPerWin} points times its confidence rank.`;
  }
  return `A correct pick scores ${pointsPerWin} ${pointsPerWin === 1 ? 'point' : 'points'}.`;
}

/**
 * A pick'em contest's rules: the winner of every game, or the team that covers when its scoring's
 * pick basis is against the spread (#720, #2018), and what a correct pick scores when its
 * settings are known (#2452).
 */
function describePickEmRules(mode: PickEmMode, rankedTopN: number | null, settings: CorrectPickSettings | null) {
  const ranked = describeRankedTopN(rankedTopN);
  const points = `${settings === null ? '' : ` ${describeCorrectPickPoints(mode, settings.pointsPerWin)}`}${ranked === '' ? '' : ` ${ranked}`}`;
  if ((settings?.pickBasis ?? GamePickBasis.STRAIGHT_UP) === GamePickBasis.STRAIGHT_UP) {
    return `${describePickEmMode(mode)}${points}`;
  }
  const pick = 'Pick the team that covers the spread in every game';
  return mode === PickEmMode.CONFIDENCE
    ? `${pick}, then rank each week’s picks by confidence. A game that lands exactly on the spread scores nothing.${points}`
    : `${pick}. A game that lands exactly on the spread scores nothing.${points}`;
}

/**
 * A survivor contest's rules (#719): one winner a week, each team once, out after a loss. With
 * `reuseTeamsOnceAllUsed` true each team is usable again once all are used (#787); null leaves
 * team reuse out, for a screen that doesn't read the contest's rules. With two `lives` (#1754) the
 * first loss costs a life and the second puts the entry out; one life reads as it always has.
 */
export function describeSurvivorRules(reuseTeamsOnceAllUsed: boolean | null, lives: number = SURVIVOR_LIVES_DEFAULT) {
  const once = reuseTeamsOnceAllUsed === null
    ? ''
    : reuseTeamsOnceAllUsed ? ', and never the same team twice until every team has been picked' : ', and never the same team twice';
  const losing = lives > 1
    ? 'A loss, a tie or a week not submitted by its first kickoff costs a life. You can lose once and stay in; a second loss puts you out. The last entries standing win.'
    : 'A loss, a tie or a week not submitted by its first kickoff puts the entry out; the last entries standing win.';
  return `Pick one team to win each week${once}. ${losing}`;
}

/** A squares contest's rules (#711) as a sentence, with when its numbers are drawn (#1760). */
export function describeSquaresRules(maxSquaresPerEntry: number) {
  return `Claim up to ${pluralize(maxSquaresPerEntry, 'box', 'boxes')} on a 10x10 grid. The numbers are drawn when the grid fills or 5 minutes before kickoff, and the box matching the last digit of each team's score wins each quarter and the final score.`;
}

/** A round of a knockout event by its number, in the event's words: "Sweet 16", "Divisional Round". */
export type RoundName = (roundNumber: number) => string;

/** A bracket contest's rules (#721): every game picked to the final before the first game. */
export function describeBracketRules() {
  return 'Fill in the whole bracket before the first game: pick the winner of every game, all the way to the final.';
}

/**
 * A contest's rules as one plain sentence, such as "Pick 1 golfer from each of 6 tiers. The best
 * 4 scores count." Keyed by contest type, so each new way of picking adds its own arm here.
 * `tierCount` is the event's; an event with no tiers yet still reads sensibly. `participant` is
 * what the event's sport calls a competitor. `salaryCap` is the event's too, named in a budget
 * sentence when it is known. `scoring` is the contest's or its template's: a pick'em's picks name
 * the team that covers where its pick basis is against the spread (#2018), and say what a correct
 * pick scores (#2452); null before a setup has one, when a pick'em reads straight up.
 */
export function formatContestRules(
  configuration: ContestRules,
  tierCount: number,
  participant: SportNoun,
  salaryCap: number | null,
  scoring: ContestScoring | null,
) {
  switch (configuration.contestType) {
    case ContestType.TIERED:
      return formatTieredRules(configuration, tierCount, participant);
    case ContestType.BUDGET_PICK:
      return formatBudgetRules(configuration, salaryCap, participant);
    case ContestType.RANDOM_DRAW:
      return formatRandomDrawRules(configuration, participant);
    case ContestType.CLUTCH_CARD:
      return formatClutchCardRules(configuration, tierCount);
    case ContestType.PICK_EM:
      return describePickEmRules(configuration.mode, configuration.rankedTopN ?? null, scoring !== null && isPickEmScoring(scoring) ? scoring.settings : null);
    case ContestType.BRACKET:
      return describeBracketRules();
    case ContestType.SURVIVOR:
      return describeSurvivorRules(configuration.reuseTeamsOnceAllUsed ?? true, configuration.lives ?? SURVIVOR_LIVES_DEFAULT);
    case ContestType.SQUARES:
      return describeSquaresRules(configuration.maxSquaresPerEntry);
  }
}

/**
 * How a knockout round-points contest scores, as members read it (#699, #2018): what a win in the
 * first round scores and how it grows each round, that a bye counts as a win (#2170) where the
 * contest scores the teams an entry holds, and the upset bonus. A bracket scores the entry's
 * picks, and a bye is never a pick, so its sentence leaves the bye out.
 */
export function describeKnockoutRoundPoints(settings: KnockoutRoundPointsSettings, contestType: ContestType) {
  const points = (count: number) => `${count} ${count === 1 ? 'point' : 'points'}`;
  const growth = settings.roundMultiplier === 1
    ? 'the same in every round'
    : `${settings.roundMultiplier === 2 ? 'doubled' : `multiplied by ${settings.roundMultiplier}`} each round after`;
  const perRound = `A win scores ${points(settings.pointsPerWin)} in the first round, ${growth}.`;
  const scoring = isPredictionContestType(contestType) ? perRound : `${perRound} A bye counts as a win.`;
  if (settings.upsetBonusPerSeed === 0) {
    return scoring;
  }
  return settings.upsetBonusPerSeed === 1
    ? `${scoring} A win over a better seed adds the seed difference.`
    : `${scoring} A win over a better seed adds the seed difference times ${settings.upsetBonusPerSeed}.`;
}

/** How many entries a team may make: a number, or "No limit" when the contest sets none. */
export function formatEntriesPerTeam(maxEntriesPerSquad: number | null | undefined) {
  return maxEntriesPerSquad == null ? 'No limit' : String(maxEntriesPerSquad);
}

/** "1 entry per member", "3 entries per member" or "No limit on entries per member", for a sentence. */
export function formatEntriesPerTeamSentence(maxEntriesPerSquad: number | null | undefined) {
  if (maxEntriesPerSquad == null) {
    return 'No limit on entries per member';
  }
  return `${pluralize(maxEntriesPerSquad, 'entry', 'entries')} per member`;
}

/** "-3.5", "+7", or "PK" for a pick'em line: a spread as a sportsbook prints it. */
export function formatSpread(spread: number): string {
  if (spread === 0) {
    return 'PK';
  }
  return spread > 0 ? `+${String(spread)}` : String(spread);
}
