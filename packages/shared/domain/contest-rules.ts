import { z } from 'zod';
import { PickEmMode, ContestEntryRefusal, ContestType } from '@poolmaster/contract';
import { ContestScoringRequestSchema } from './contest-scoring';
import type { ContestTypeDefinition, ContestTypeRulesLimits } from './contest-type-definition';

/**
 * A contest's rules (#93): one shape per contest type, told apart by `contestType`, which
 * always matches the contest's own. A new contest type adds its own arm here.
 *
 * - **Tiered:** the entry picks `picksPerTier` golfers from each of the event's tiers, so its
 *   roster is the event's tier count times `picksPerTier` (see tiered-roster.ts).
 * - **Budget:** the entry picks `rosterSize` golfers whose prices fit under the salary cap. The
 *   cap is the event's (its field was priced against it), copied onto the contest when it is
 *   created or its rules change; the commissioner never sets it.
 * - **Clutch Card:** the entry picks `picksPerTier` players from each tier of the first covered
 *   slot's player tier set (#2030), the stars of the teams still in, and scores their box-score
 *   stats in every covered game their team plays.
 * - **Random draw:** nobody picks. The commissioner's draw deals each entry `picksPerEntry`
 *   members of the field at random (#601).
 *
 * - **Pick'em:** a prediction contest (#716). The entry picks the winner of every game of each
 *   of the contest's events; `mode` says whether it also ranks them by confidence.
 * - **Bracket:** a prediction contest on one knockout event (#721). The entry picks the winner of
 *   every game before the event starts, and a correct pick scores its round's value.
 * - **Survivor:** a prediction contest (#719). Each week the entry picks one team to win, never one
 *   it picked in an earlier week; a loss, a tie or a week left unsubmitted puts it out. With
 *   `reuseTeamsOnceAllUsed` (#787), an entry that has used every team starts again with all of them.
 *   With `lives` 2 (#1754) the first such week costs a life and the entry stays in; the second puts it out.
 * - **Squares:** a squares contest on one game (#711). The entry claims up to `maxSquaresPerEntry`
 *   boxes of a 10x10 grid; nothing is picked or scored by a definition.
 *
 * In each roster type, the best `countedScores` golfer scores count toward the entry's total.
 */

/*
 * Each contest type's limits on its own rules, stated once here: the schemas below check them, and
 * the type's definition carries them (`ContestTypeDefinition.rulesLimits`), which is where anything
 * that shows or sends a limit reads it.
 */

/** A budget contest's rules limits. */
export const BUDGET_RULES_LIMITS = {
  /**
   * The fewest field members a roster may hold (#4428). With fewer, the best of the field and the
   * cheapest of it cost more than the budget together (`priceFieldInBands`), so no entry could pick it.
   */
  rosterSizeMin: 3,
  /** The most field members a roster may hold. */
  rosterSizeMax: 12,
} as const satisfies Partial<ContestTypeRulesLimits>;

const countedScoresSchema = z.number().int().min(1)
  .describe('How many golfer scores count toward the entry total, best first. At most the roster size.');

export const TieredContestRulesSchema = z.object({
  contestType: z.literal(ContestType.TIERED),
  picksPerTier: z.number().int().min(1)
    .describe("How many golfers an entry picks from each of the event's tiers. The entry's total picks is the event's tier count times this."),
  countedScores: countedScoresSchema,
}).describe('Tiered rules: pick the same number of golfers from every tier of the event.');
export type TieredContestRules = z.infer<typeof TieredContestRulesSchema>;

export const BudgetContestRulesSchema = z.object({
  contestType: z.literal(ContestType.BUDGET_PICK),
  rosterSize: z.number().int().min(BUDGET_RULES_LIMITS.rosterSizeMin).max(BUDGET_RULES_LIMITS.rosterSizeMax)
    .describe('How many golfers an entry picks, from anywhere in the field.'),
  countedScores: countedScoresSchema,
}).describe("Budget rules: pick a roster of golfers whose prices fit under the event's salary cap.");
export type BudgetContestRules = z.infer<typeof BudgetContestRulesSchema>;

export const ClutchCardContestRulesSchema = z.object({
  contestType: z.literal(ContestType.CLUTCH_CARD),
  picksPerTier: z.number().int().min(1)
    .describe("How many players an entry picks from each tier of the player tier set. The entry's total picks is the set's tier count times this."),
  countedScores: z.number().int().min(1)
    .describe('How many player scores count toward the entry total, best first. At most the entry\'s total picks.'),
}).describe("Clutch Card rules (#2030): pick the same number of players from every tier of the event's player tier set; each scores their box-score stats in every covered game.");
export type ClutchCardContestRules = z.infer<typeof ClutchCardContestRulesSchema>;

/** A random draw's rules limits. */
export const RANDOM_DRAW_RULES_LIMITS = {
  /** The most field members a draw deals one entry: the budget roster's ceiling. */
  picksPerEntryMax: BUDGET_RULES_LIMITS.rosterSizeMax,
} as const satisfies Partial<ContestTypeRulesLimits>;

export const RandomDrawContestRulesSchema = z.object({
  contestType: z.literal(ContestType.RANDOM_DRAW),
  picksPerEntry: z.number().int().min(1).max(RANDOM_DRAW_RULES_LIMITS.picksPerEntryMax)
    .describe('How many members of the field the draw deals each entry.'),
  countedScores: countedScoresSchema,
}).describe("Random-draw rules: the commissioner's draw deals every entry the same number of the field at random.");
export type RandomDrawContestRules = z.infer<typeof RandomDrawContestRulesSchema>;

const PICK_EM_RULES_DESCRIPTION = "Pick'em rules: pick a team in every game of each event, by its mode. What a correct pick names, the winner or the team that covers the spread, is a scoring setting (#2018).";
const pickEmMode = z.enum(PickEmMode)
  .describe('STRAIGHT_UP: pick the winner of every game. CONFIDENCE: also give each game of a week a value from 1 to its number of games, each used once.');
const rankedTopN = z.number().int().min(1);
const RANKED_TOP_N_DESCRIPTION = "A ranked pick'em (#2165): only the week's games with a team ranked this or better in the week's poll are picked, scored and given confidence values, and the slate is set when the poll arrives. Offered only on a league whose feed sends a weekly poll, and at most the number of teams it ranks (422 PICK_EM_RANKED_TOP_N_UNAVAILABLE otherwise).";

/**
 * A pick'em's rules as a commissioner sends them: `rankedTopN` may be left out. `storedContestRules`
 * writes it in (null: every game), so only a request has this shape.
 */
const PickEmContestRulesRequestSchema = z.object({
  contestType: z.literal(ContestType.PICK_EM),
  mode: pickEmMode,
  rankedTopN: rankedTopN.nullable().optional()
    .describe(`${RANKED_TOP_N_DESCRIPTION} Left out or null: every game of the week.`),
}).describe(PICK_EM_RULES_DESCRIPTION);
type PickEmContestRulesRequest = z.infer<typeof PickEmContestRulesRequestSchema>;

/**
 * A pick'em's rules as they are stored and as every response carries them (#2165, #3162): `rankedTopN`
 * always there, null for every game, so nothing that reads a contest's or a template's rules applies a default.
 */
export const PickEmContestRulesSchema = z.object({
  contestType: z.literal(ContestType.PICK_EM),
  mode: pickEmMode,
  rankedTopN: rankedTopN.nullable()
    .describe(`${RANKED_TOP_N_DESCRIPTION} Null: every game of the week.`),
}).describe(PICK_EM_RULES_DESCRIPTION);
export type PickEmContestRules = z.infer<typeof PickEmContestRulesSchema>;

export const BracketContestRulesSchema = z.object({
  contestType: z.literal(ContestType.BRACKET),
}).describe('Bracket rules: pick the winner of every game of one knockout event, from the first round to the final, before its first game.');
export type BracketContestRules = z.infer<typeof BracketContestRulesSchema>;

/** A survivor entry's lives when its rules name none (#1754). */
const SURVIVOR_LIVES_DEFAULT = 1;
/** A survivor's rules limits. */
export const SURVIVOR_RULES_LIMITS = {
  /** The most lives an entry may have (#1754): two, so an entry can lose once and stay in. */
  livesMax: 2,
} as const satisfies Partial<ContestTypeRulesLimits>;

const SURVIVOR_RULES_DESCRIPTION = 'Survivor rules: pick one team to win each week, each team once (a cycle, when teams can be picked again). A loss, a tie or a week left unsubmitted costs a life, and the entry is out when its last life is gone; the last entries standing win.';
const survivorLives = z.number().int().min(1).max(SURVIVOR_RULES_LIMITS.livesMax);

/**
 * A survivor's rules as a commissioner sends them: `lives` and `reuseTeamsOnceAllUsed` may be left
 * out. `storedContestRules` writes both in, so only a request has this shape.
 */
const SurvivorContestRulesRequestSchema = z.object({
  contestType: z.literal(ContestType.SURVIVOR),
  lives: survivorLives.optional()
    .describe('How many weeks an entry can lose before it is out (#1754): 1 or 2. A loss, a tie or a week left unsubmitted each cost a life; with 2 the entry stays in after the first and is out at the second. Left out, 1.'),
  reuseTeamsOnceAllUsed: z.boolean().optional()
    .describe('Whether teams can be picked again once every team is used (#787). Each entry has its own cycle: once it has picked every team in the contest\'s weeks, each is usable once more. It matters only in a contest with more weeks than the league has teams. Left out, yes.'),
}).describe(SURVIVOR_RULES_DESCRIPTION);
type SurvivorContestRulesRequest = z.infer<typeof SurvivorContestRulesRequestSchema>;

/**
 * A survivor's rules as they are stored and as every response carries them (#2120, #3162): both
 * values always there, so nothing that reads a contest's or a template's rules applies a default.
 */
export const SurvivorContestRulesSchema = z.object({
  contestType: z.literal(ContestType.SURVIVOR),
  lives: survivorLives
    .describe('How many weeks an entry can lose before it is out (#1754): 1 or 2. A loss, a tie or a week left unsubmitted each cost a life; with 2 the entry stays in after the first and is out at the second.'),
  reuseTeamsOnceAllUsed: z.boolean()
    .describe('Whether teams can be picked again once every team is used (#787). Each entry has its own cycle: once it has picked every team in the contest\'s weeks, each is usable once more. It matters only in a contest with more weeks than the league has teams.'),
}).describe(SURVIVOR_RULES_DESCRIPTION);
export type SurvivorContestRules = z.infer<typeof SurvivorContestRulesSchema>;


/** How many rows, and how many columns, a squares grid has: one for each last digit of a score. */
export const SQUARES_GRID_SIZE = 10;
/** A squares contest's rules limits. */
export const SQUARES_RULES_LIMITS = {
  /** The most boxes one entry may hold: the whole grid. */
  maxSquaresPerEntryMax: SQUARES_GRID_SIZE * SQUARES_GRID_SIZE,
} as const satisfies Partial<ContestTypeRulesLimits>;

export const SquaresContestRulesSchema = z.object({
  contestType: z.literal(ContestType.SQUARES),
  maxSquaresPerEntry: z.number().int().min(1).max(SQUARES_RULES_LIMITS.maxSquaresPerEntryMax)
    .describe('How many boxes one entry may claim. A squares contest takes one entry per squad, so this is the cap per squad. It can change until the digits are drawn; lowering it takes no box away.'),
}).describe('Squares rules: claim boxes of a 10x10 grid on one game; the digits are drawn along each side, and the box at each scoring moment\'s last digits wins it.');
export type SquaresContestRules = z.infer<typeof SquaresContestRulesSchema>;

/** The rules' bounds (#2107) as the API hands them to the rules form, so it holds none of its own, with the one a league's feed sets (#2165). A rule's starting value is its template's (#3162). */
export interface ContestRulesLimits {
  rosterSizeMin: number;
  rosterSizeMax: number;
  picksPerEntryMax: number;
  maxSquaresPerEntryMax: number;
  livesMax: number;
  /** The most a ranked pick'em's `rankedTopN` may be: how many teams the league's weekly poll ranks; null where its feed sends no poll, so it is not offered. */
  rankedTopNMax: number | null;
}

/**
 * The bounds of every contest type's rules, from every type's definition (`allDefinitions()`), on a
 * league whose weekly poll ranks `pollRankCount` teams; null for one with no poll (#2165). Each is
 * the widest any contest type allows that rule.
 */
export function contestRulesLimits(definitions: readonly Pick<ContestTypeDefinition, 'rulesLimits'>[], pollRankCount: number | null): ContestRulesLimits {
  const limitsOf = (limit: keyof ContestTypeRulesLimits) => definitions.flatMap(({ rulesLimits }) => rulesLimits[limit] ?? []);
  const most = (limit: keyof ContestTypeRulesLimits) => Math.max(...limitsOf(limit));
  return {
    rosterSizeMin: Math.min(...limitsOf('rosterSizeMin')),
    rosterSizeMax: most('rosterSizeMax'),
    picksPerEntryMax: most('picksPerEntryMax'),
    maxSquaresPerEntryMax: most('maxSquaresPerEntryMax'),
    livesMax: most('livesMax'),
    rankedTopNMax: pollRankCount,
  };
}

/** Every number of picks a budget contest may have, fewest first: the sizes an event's field is priced for (#4428). The bounds are every league's alike. */
export function budgetRosterSizes(): number[] {
  const { rosterSizeMin, rosterSizeMax } = BUDGET_RULES_LIMITS;
  return Array.from({ length: rosterSizeMax - rosterSizeMin + 1 }, (_, index) => rosterSizeMin + index);
}

/** Whether `rules` set a top N the league cannot take (#2165): it sends no poll, or ranks fewer teams. */
export function rankedTopNUnavailable(rules: ContestRulesInput, limits: Pick<ContestRulesLimits, 'rankedTopNMax'>): boolean {
  if (rules.contestType !== ContestType.PICK_EM) return false;
  return rankedTopNBeyondPoll(rules.rankedTopN ?? null, limits.rankedTopNMax);
}

/**
 * Whether a ranked pick'em's top N is out of reach of a poll ranking `pollRankCount` teams, or of
 * no poll at all (null); a top N of null counts every game and needs none (#2165, #2567).
 */
export function rankedTopNBeyondPoll(rankedTopN: number | null, pollRankCount: number | null): boolean {
  return rankedTopN !== null && (pollRankCount === null || rankedTopN > pollRankCount);
}

/**
 * A contest type's rules with more fields, keeping the rules' own description. Zod's
 * `.extend()` builds a new schema, and a description set with `.describe()` stays on the old
 * one, so the API document would lose the text that says what each rules shape is.
 */
export function extendRules<RulesShape extends z.ZodRawShape, Shape extends z.ZodRawShape>(
  rules: z.ZodObject<RulesShape>,
  shape: Shape,
) {
  const extended = rules.extend(shape);
  return rules.description === undefined ? extended : extended.describe(rules.description);
}

/**
 * Every union of the contest types' rules lists survivor, then bracket, last. Their rules require
 * nothing but `contestType`, and the API validates a union as an `anyOf` with Fastify's
 * `removeAdditional`: a branch whose required fields all match goes on to strip every field it
 * does not know, so a survivor or bracket branch tried before another type removes that type's
 * rules (a squares contest's box limit) before its own branch is reached (#711). Bracket comes
 * after survivor because its fields are a subset of survivor's, so survivor strips none of them.
 */
/**
 * The rules a commissioner chooses, and a template presets: one contest type's shape. Stored as
 * typed rows (#2120), so no rules are parsed here; the request schemas below are the unions.
 */
export type ContestRules =
  | TieredContestRules
  | BudgetContestRules
  | RandomDrawContestRules
  | ClutchCardContestRules
  | PickEmContestRules
  | SquaresContestRules
  | SurvivorContestRules
  | BracketContestRules;

/** The contest types whose entries pick `picksPerTier` from every tier of their set: a tiered roster and a Clutch Card (#2030). */
const PICKS_BY_TIER_CONTEST_TYPES: readonly ContestType[] = [ContestType.TIERED, ContestType.CLUTCH_CARD];

/** Whether a contest of `contestType` picks by tier (`PICKS_BY_TIER_CONTEST_TYPES`), so reads its set's tiers. */
export function picksByTier(contestType: ContestType): boolean {
  return PICKS_BY_TIER_CONTEST_TYPES.includes(contestType);
}

/** Whether a contest of `contestType` picks by price, under its set's salary cap, so needs that set priced: a budget contest. */
export function picksByPrice(contestType: ContestType): boolean {
  return contestType === ContestType.BUDGET_PICK;
}

/** The number of picks whose prices a contest under `rules` reads (#4428): a budget contest's roster size; null for one that picks without prices, or has no rules yet. */
export function pricedRosterSizeOf(rules: ContestRules | null | undefined): number | null {
  return rules?.contestType === ContestType.BUDGET_PICK ? rules.rosterSize : null;
}

/** Whether `rules` are a contest's that picks by tier (`picksByTier`), so name its picks per tier. */
export function isPicksByTierRules(rules: ContestRules): rules is TieredContestRules | ClutchCardContestRules {
  return picksByTier(rules.contestType);
}

/**
 * A contest's survivor lives from its rules (#1754); 1 for rules of any other contest type, and
 * for a contest with no rules row.
 */
export function survivorLivesOf(rules: ContestRules | null | undefined): number {
  return rules?.contestType === ContestType.SURVIVOR ? rules.lives : SURVIVOR_LIVES_DEFAULT;
}

/**
 * Rules as a request names them: a survivor's `lives` and `reuseTeamsOnceAllUsed`, and a pick'em's
 * `rankedTopN`, may be left out.
 * `storedContestRules` turns them into `ContestRules`, the only way to get one from a request.
 */
export type ContestRulesInput =
  | Exclude<ContestRules, SurvivorContestRules | PickEmContestRules>
  | SurvivorContestRulesRequest
  | PickEmContestRulesRequest;

/** Whether a survivor's teams can be picked again once all are used (#787), when its rules name nothing. */
const SURVIVOR_REUSE_TEAMS_DEFAULT = true;

/**
 * Rules as they are stored (#2120): a survivor's `lives` and `reuseTeamsOnceAllUsed` written in,
 * their defaults applied when the request names none; a pick'em's `rankedTopN` written as null
 * when it names none (#2165); every other type's as given. Applied once,
 * on write, so a stored survivor always carries both and no read infers them.
 */
export function storedContestRules(rules: ContestRulesInput): ContestRules {
  // A pick'em with no top N picks every game (#2165): stored as null, so no read infers it.
  if (rules.contestType === ContestType.PICK_EM) return { contestType: rules.contestType, mode: rules.mode, rankedTopN: rules.rankedTopN ?? null };
  if (rules.contestType !== ContestType.SURVIVOR) return rules;
  return {
    contestType: rules.contestType,
    lives: rules.lives ?? SURVIVOR_LIVES_DEFAULT,
    reuseTeamsOnceAllUsed: rules.reuseTeamsOnceAllUsed ?? SURVIVOR_REUSE_TEAMS_DEFAULT,
  };
}

/**
 * A contest's rules that no event can make valid (#2626): the checks a contest and the template
 * it is made from are both held to, so a template can never be saved that no contest can be made
 * from. The checks that need the contest's events (tiers, prices, games) stay with the contest.
 */
export type ContestRulesProblem =
  | { kind: 'ENTRY_LIMIT_NOT_FIXED'; fixedEntryLimit: number }
  | { kind: 'DRAW_COUNTS_MORE_THAN_IT_DEALS'; countedScores: number; picksPerEntry: number }
  | { kind: 'BUDGET_COUNTS_MORE_THAN_ITS_ROSTER'; countedScores: number; rosterSize: number };

/** The first problem with `rules` and their entries-per-team limit (null is unlimited), or null. `typeDefinition` is what the rules' contest type is. */
export function contestRulesProblem(rules: ContestRulesInput, maxEntriesPerSquad: number | null, typeDefinition: Pick<ContestTypeDefinition, 'fixedEntryLimit'>): ContestRulesProblem | null {
  const { fixedEntryLimit } = typeDefinition;
  // A contest type that fixes its entry limit takes that limit and no other (#2629): the API
  // refuses a wrong one rather than storing what it was not sent.
  if (fixedEntryLimit !== null && maxEntriesPerSquad !== fixedEntryLimit) {
    return { kind: 'ENTRY_LIMIT_NOT_FIXED', fixedEntryLimit };
  }
  if (rules.contestType === ContestType.RANDOM_DRAW && rules.countedScores > rules.picksPerEntry) {
    return { kind: 'DRAW_COUNTS_MORE_THAN_IT_DEALS', countedScores: rules.countedScores, picksPerEntry: rules.picksPerEntry };
  }
  if (rules.contestType === ContestType.BUDGET_PICK && rules.countedScores > rules.rosterSize) {
    return { kind: 'BUDGET_COUNTS_MORE_THAN_ITS_ROSTER', countedScores: rules.countedScores, rosterSize: rules.rosterSize };
  }
  return null;
}

export const MaxEntriesPerSquadSchema = z.number().int().min(1).nullable()
  .describe('Maximum entries a team may make. Null means unlimited; required, so an edit that sets unlimited is never read as no change (#2626). Where the contest type fixes the limit (`fixedEntryLimit`, #2629), it must be that limit.');

const scoringSchema = ContestScoringRequestSchema.optional()
  .describe("The contest's scoring definition and its settings (a finish-position contest's place points, a golf contest's unplayed-round score, a knockout's points per win, a pick'em's points and pick basis). Its definition must be the one the contest's setup scores by (422 CONTEST_SCORING_DEFINITION_NOT_ALLOWED). Omitted on create, the setup's settings apply; omitted on a rules change, the contest keeps its scoring. Survivor and squares take none.");

const withEntryLimitAndScoring = { maxEntriesPerSquad: MaxEntriesPerSquadSchema, scoring: scoringSchema };

/**
 * Rules with an entries-per-team limit and, optionally, scoring settings: what a commissioner
 * sends when creating a contest or changing its rules. The scoring settings are stored on the
 * contest's scoring configuration (#2018), not in its rules.
 */
export const ContestRulesRequestSchema = z.discriminatedUnion('contestType', [
  extendRules(TieredContestRulesSchema, withEntryLimitAndScoring),
  extendRules(BudgetContestRulesSchema, withEntryLimitAndScoring),
  extendRules(RandomDrawContestRulesSchema, withEntryLimitAndScoring),
  extendRules(ClutchCardContestRulesSchema, withEntryLimitAndScoring),
  extendRules(PickEmContestRulesRequestSchema, withEntryLimitAndScoring),
  extendRules(SquaresContestRulesSchema, withEntryLimitAndScoring),
  // Last, with bracket: see the note above `ContestRules`.
  extendRules(SurvivorContestRulesRequestSchema, withEntryLimitAndScoring),
  extendRules(BracketContestRulesSchema, withEntryLimitAndScoring),
]);
export type ContestRulesRequest = z.infer<typeof ContestRulesRequestSchema>;

const withEntryLimitScoringAndName = {
  ...withEntryLimitAndScoring,
  name: z.string().trim().min(1).max(100).optional()
    .describe('The contest\'s new name; omitted, the contest keeps its name.'),
};

/**
 * A contest's rules change with, optionally, its new name (#2626): what Edit contest sends, so
 * the rename and the rules are one write. Ordered as `ContestRulesRequestSchema`.
 */
export const ContestRulesEditRequestSchema = z.discriminatedUnion('contestType', [
  extendRules(TieredContestRulesSchema, withEntryLimitScoringAndName),
  extendRules(BudgetContestRulesSchema, withEntryLimitScoringAndName),
  extendRules(RandomDrawContestRulesSchema, withEntryLimitScoringAndName),
  extendRules(ClutchCardContestRulesSchema, withEntryLimitScoringAndName),
  extendRules(PickEmContestRulesRequestSchema, withEntryLimitScoringAndName),
  extendRules(SquaresContestRulesSchema, withEntryLimitScoringAndName),
  // Last, with bracket: see the note above `ContestRules`.
  extendRules(SurvivorContestRulesRequestSchema, withEntryLimitScoringAndName),
  extendRules(BracketContestRulesSchema, withEntryLimitScoringAndName),
]);

/**
 * Whether a budget roster can be filled under a cap: the `rosterSize` cheapest prices summed in
 * cents, so prices like 33.33 add up exactly. False when there are fewer prices than places.
 */
export function canFillBudgetRoster(prices: readonly number[], rosterSize: number, salaryCap: number): boolean {
  if (prices.length < rosterSize) {
    return false;
  }
  const cheapestCents = prices
    .map(toCents)
    .sort((left, right) => left - right)
    .slice(0, rosterSize)
    .reduce((sum, cents) => sum + cents, 0);
  return cheapestCents <= toCents(salaryCap);
}

/** A dollar amount as whole cents. Money is summed in cents, never as floating dollars. */
export function toCents(dollars: number): number {
  return Math.round(dollars * 100);
}

/**
 * What a budget lineup's picks cost, in whole cents: the one sum the pick room judges a lineup
 * against its cap by and every read shows (#93, #3140). A pick with no price adds nothing.
 */
export function lineupSpentCents(prices: readonly (number | null | undefined)[]): number {
  return prices.reduce<number>((sum, price) => sum + (price === null || price === undefined ? 0 : toCents(price)), 0);
}

/** `lineupSpentCents` in dollars, as the entry reads show it. */
export function lineupSpent(prices: readonly (number | null | undefined)[]): number {
  return lineupSpentCents(prices) / 100;
}

/**
 * Whether a team holding `entryCount` entries may start another under the contest's most entries
 * per team (null: no limit): the team's clause of `teamEntryRefusal`.
 */
function squadHasEntryRoom(entryCount: number, maxEntriesPerSquad: number | null): boolean {
  return maxEntriesPerSquad === null || entryCount < maxEntriesPerSquad;
}

/**
 * Whether a contest holding `allEntryCount` entries, every team's drafts included, takes another
 * under its cap (`entriesPerContest`, null: no limit; #947, #987): the cap's clause of
 * `contestEntryRefusal`, and what the contest read answers as `isFull` (#3133).
 */
export function contestHasEntryRoom(allEntryCount: number, entriesPerContest: number | null): boolean {
  return entriesPerContest === null || allEntryCount < entriesPerContest;
}

/** Why a contest's coverage (its event and starting slot) cannot change now (#2014). */
export const CoverageChangeRefusal = {
  /** Once a contest opens, what it covers is fixed. */
  NOT_SET_UP: 'NOT_SET_UP',
  /**
   * A squares contest covers its game's slot, chosen with its game at create (#711): moving it
   * would leave that game on an event it no longer covers, so its event stays.
   */
  SQUARES: 'SQUARES',
} as const;
export type CoverageChangeRefusal = (typeof CoverageChangeRefusal)[keyof typeof CoverageChangeRefusal];
/** What decides whether a team may start another entry in a contest now, whoever else has entered it. */
export interface TeamEntryFacts {
  /** Whether the contest takes entries now (`areContestEntriesOpen`): it is Open and undrawn, its league is active and no event has locked. */
  entriesOpen: boolean;
  /** Whether the viewer has an active team in the contest's league. */
  hasTeam: boolean;
  /** The entries the team holds in the contest, drafts included. */
  teamEntryCount: number;
  /** The most entries the contest gives one team; null for no limit. */
  maxEntriesPerSquad: number | null;
}

/** What decides whether a team can start another entry in a contest now. */
export interface ContestEntryFacts extends TeamEntryFacts {
  /** Every entry the contest holds, drafts included. Counts for nothing without a cap. */
  allEntryCount: number;
  /** The contest's cap from its league's plan and its expansion; null for none. */
  entriesPerContest: number | null;
}

/**
 * Why a team may not start another entry in a contest now, before asking whether the contest is
 * full (#4445): the first three reasons of `contestEntryRefusal`, so never `CONTEST_FULL`. What a
 * list of the team's own entries answers, which counts no contest's entries.
 * Don't use for: whether the create takes an entry (`contestEntryRefusal`).
 */
export function teamEntryRefusal(facts: TeamEntryFacts): ContestEntryRefusal | null {
  if (!facts.entriesOpen) return ContestEntryRefusal.ENTRIES_CLOSED;
  if (!facts.hasTeam) return ContestEntryRefusal.NO_TEAM;
  return squadHasEntryRoom(facts.teamEntryCount, facts.maxEntriesPerSquad) ? null : ContestEntryRefusal.TEAM_ENTRIES_USED;
}

/**
 * Why a team cannot start another entry in a contest now, or null when it can (#2633, #4445): the
 * first reason that holds, in `ContestEntryRefusalOrder`. The one rule the entry create refuses by,
 * judged again under the contest's lock, and the contest's detail answers. It reads nothing: each
 * fact comes from its owner.
 * Don't use for: whether the contest is full whatever the team (`contestHasEntryRoom`).
 */
export function contestEntryRefusal(facts: ContestEntryFacts): ContestEntryRefusal | null {
  const ofTeam = teamEntryRefusal(facts);
  if (ofTeam !== null) return ofTeam;
  return contestHasEntryRoom(facts.allEntryCount, facts.entriesPerContest) ? null : ContestEntryRefusal.CONTEST_FULL;
}
