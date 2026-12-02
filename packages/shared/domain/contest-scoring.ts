import { z } from 'zod';
import type { AssertTrue } from './assert-never';

import { ContestType, GameSideStatus, TiebreakerKind } from './enums';
import { isRosterContestType } from './contest-validity';
import { ScoringFamily } from './sports/scoring-family';
import type { ContestTiebreaker } from './contest-management-types';
import type { SportEventParticipantStanding } from './sport-catalog-types';

/**
 * Only ids with a live scoring engine are listed. The exhaustive
 * `PARTICIPANT_SCORING_DEFINITIONS` record below means an id added here fails
 * the build until its direction, unit and format are declared.
 */
export const ParticipantScoringDefinitionIdSchema = z.enum([
  'GOLF_RELATIVE_TO_PAR_TOTAL',
  'FINISH_POSITION_POINTS',
  'KNOCKOUT_ROUND_POINTS',
]);
export type ParticipantScoringDefinitionId = z.infer<
  typeof ParticipantScoringDefinitionIdSchema
>;

/**
 * Direction of merit is a property of the thing being measured, not of a
 * contest or a sport: golf stroke play is lower-is-better, Stableford points
 * in the same sport are higher-is-better.
 */
export type ScoreDirection = 'LOWER_IS_BETTER' | 'HIGHER_IS_BETTER';

/** What a scoring definition's number counts. */
export type ScoreUnit = 'STROKES_TO_PAR' | 'POINTS';

export interface ParticipantScoringDefinition {
  /** Direction of merit for the raw number this definition produces. */
  direction: ScoreDirection;
  /** What the number counts — for display, and to catch unit mismatches. */
  unit: ScoreUnit;
  /** How one raw value renders. The only formatter for this measure, on every surface. */
  format: (value: number) => string;
  /**
   * How one participant's round renders under this measure — the per-round column of a
   * leaderboard. Here rather than in each client because the server no longer preformats it
   * (#248 deleted `displayType`/`displayValue`): a client reads the definition id off the
   * leaderboard response and renders every round through this one function. Null for a measure
   * with no per-round score (finish-position points: a race has one result, not round scores).
   */
  formatRound: ((round: ParticipantRoundScore) => string) | null;
}

/**
 * One participant's scored round, as a formatter needs it. `status` is the round's Game side
 * status, null while the participant is still playing it.
 */
export interface ParticipantRoundScore {
  status: GameSideStatus | null;
  strokes: number;
  scoreToPar: number;
}

const formatStrokesToPar = (value: number): string =>
  value === 0 ? 'E' : value > 0 ? `+${value}` : String(value);

/**
 * Exhaustive over the definition ids (`satisfies`), and typed per id, so a caller naming one
 * definition gets its own formatters: golf's to-par total always formats rounds.
 */
export const PARTICIPANT_SCORING_DEFINITIONS = {
  GOLF_RELATIVE_TO_PAR_TOTAL: {
    direction: 'LOWER_IS_BETTER',
    unit: 'STROKES_TO_PAR',
    format: formatStrokesToPar,
    // Strokes once a round is complete, to par while it is still being played (or ended short:
    // a withdrawal or a missed cut shows where the golfer stood against par).
    formatRound: (round: ParticipantRoundScore): string => (round.status === GameSideStatus.FINISHED
      ? String(round.strokes)
      : formatStrokesToPar(round.scoreToPar)),
  },
  /**
   * Finish position (#622): the points a runner's finishing place earns from the contest's points
   * table, more is better. A race has one result, so there is no per-round score.
   */
  FINISH_POSITION_POINTS: {
    direction: 'HIGHER_IS_BETTER',
    unit: 'POINTS',
    format: (value: number): string => String(value),
    formatRound: null,
  },
  /**
   * Knockout round points (#699): the value of each round a team wins a match in, plus an upset
   * bonus when the contest has one on, more is better. A match is one result, not round scores.
   */
  KNOCKOUT_ROUND_POINTS: {
    direction: 'HIGHER_IS_BETTER',
    unit: 'POINTS',
    format: (value: number): string => String(value),
    formatRound: null,
  },
} as const satisfies Record<ParticipantScoringDefinitionId, ParticipantScoringDefinition>;

/** A score as the contest's participant scoring definition shows it: "+3" to par, "25" points. */
export function formatParticipantScore(definitionId: ParticipantScoringDefinitionId, value: number): string {
  return PARTICIPANT_SCORING_DEFINITIONS[definitionId].format(value);
}

/** The most places a finish-position points table may score. */
export const FINISH_POSITION_POINTS_TABLE_MAX_PLACES = 50;

/**
 * A finish-position contest's settings (#622, plans/racing-sports.md Q9.1): `pointsTable[0]` is
 * what first place scores, `pointsTable[1]` second, and so on; a place beyond the table scores 0.
 * A runner that did not finish, was disqualified or did not start scores `didNotFinishPoints`.
 * A better place never scores fewer points than a worse one.
 */
export const FinishPositionPointsSettingsSchema = z.object({
  pointsTable: z.array(z.number().int().min(0))
    .min(1)
    .max(FINISH_POSITION_POINTS_TABLE_MAX_PLACES)
    .refine(
      (table) => table.every((points, index) => index === 0 || points <= table[index - 1]),
      { error: 'A better finishing place cannot score fewer points than a worse one.' },
    )
    .describe(`Points by finishing place: the first value is what the winner scores, the second second place, and so on, at most ${FINISH_POSITION_POINTS_TABLE_MAX_PLACES} places. Never increasing. A place beyond the table scores 0. Win / Place / Show is [5, 3, 1].`),
  // Required rather than defaulted: the settings travel inside a discriminated union, where a
  // JSON Schema default is not applied, and a template states its 0 like every other value.
  didNotFinishPoints: z.number().int().min(0)
    .describe('What a runner scores when it did not finish, was disqualified or did not start (including one scratched after picks closed). Usually 0.'),
}).describe('Finish-position points settings: the contest\'s points table and its "did not finish" value.');
export type FinishPositionPointsSettings = z.infer<typeof FinishPositionPointsSettingsSchema>;

/** The most rounds a knockout round-points table may score: a 128-place draw plays seven, the NFL four. */
const KNOCKOUT_ROUND_VALUES_MAX_ROUNDS = 8;

/** How a knockout win over a better seed earns more (plans/knockout-and-pickem-design.md §3.2). */
export const UpsetBonusRule = {
  NONE: 'NONE',
  /** The winner's seed minus the loser's, times the multiplier, when the winner is the worse seed. */
  SEED_DIFFERENCE: 'SEED_DIFFERENCE',
} as const;
export type UpsetBonusRule = (typeof UpsetBonusRule)[keyof typeof UpsetBonusRule];

// The arm with a field of its own goes first: request validation tries the OpenAPI anyOf in order
// and strips a field the arm does not declare, so a NONE arm tried first would drop `multiplier`.
export const UpsetBonusSchema = z.discriminatedUnion('rule', [
  z.object({
    rule: z.literal(UpsetBonusRule.SEED_DIFFERENCE),
    multiplier: z.number().int().min(1).describe('What each seed of difference is worth. 1 is the usual rule; 2 doubles the bonus.'),
  }),
  z.object({ rule: z.literal(UpsetBonusRule.NONE) }),
]).describe('The upset bonus: none, or the seed difference times a multiplier when a worse seed (a higher number) beats a better one. No bonus for equal seeds or when the better seed wins. An unseeded team counts as the field\'s worst seed.');
export type UpsetBonus = z.infer<typeof UpsetBonusSchema>;

/**
 * A knockout contest's settings (#699, plans/knockout-and-pickem-design.md §3.2): `roundValues[0]`
 * is what a round-1 win scores, `roundValues[1]` a round-2 win, and so on, one value per round of
 * the event (contest setup refuses a table of another length). A bye counts as a win (#2170): a
 * team placed straight into a later round scores the value of each round it skipped once that
 * round is decided, with no upset bonus.
 */
export const KnockoutRoundPointsSettingsSchema = z.object({
  roundValues: z.array(z.number().int().min(0))
    .min(1)
    .max(KNOCKOUT_ROUND_VALUES_MAX_ROUNDS)
    .describe(`Points for a win in each round, round 1 first, one value per round of the event (at most ${KNOCKOUT_ROUND_VALUES_MAX_ROUNDS}). Doubling for a six-round bracket is [1, 2, 4, 8, 16, 32]. A bye counts as a win: a team placed straight into a later round scores each skipped round's value once that round is decided, with no upset bonus.`),
  upsetBonus: UpsetBonusSchema,
}).describe('Knockout round-points settings: the value of a win in each round and the upset bonus.');
export type KnockoutRoundPointsSettings = z.infer<typeof KnockoutRoundPointsSettingsSchema>;

/** The most strokes over par an unplayed golf round may score. */
const UNPLAYED_ROUND_TO_PAR_MAX = 20;

/**
 * A golf to-par contest's settings: what each round a golfer did not play (a missed cut, a
 * withdrawal, no score once the field moved past it) adds to their contest to-par. A fixed number
 * against par, never read off a course's par: +8 is the usual rule, an 80 on a par 72.
 */
const GolfRelativeToParTotalSettingsSchema = z.object({
  // Required rather than defaulted, like every other setting: the settings travel inside a
  // discriminated union, where a JSON Schema default is not applied.
  unplayedRoundToPar: z.number().int().min(0).max(UNPLAYED_ROUND_TO_PAR_MAX)
    .describe(`What each round a golfer did not play (missed cut, withdrawal, or no score once the field moved past it) adds to their contest score, in strokes over par, 0 to ${UNPLAYED_ROUND_TO_PAR_MAX}. 8 is the usual rule.`),
}).describe('Golf to-par total settings: what an unplayed round scores against par.');

/**
 * What a contest may set for its scoring definition: the Zod schema of a participant scoring
 * rule's `config` column, keyed by the definition id. Exhaustive over the definition ids, so a
 * definition added above fails the build until its settings are declared, even when it takes
 * none. The column is written through these types and read back through these schemas
 * (`parseContestScoringSettings`), so it is typed on both sides.
 *
 * Golf's to-par total takes what an unplayed round scores. Its schema strips unknown keys rather
 * than refusing them, because rules written before the settings were typed can still carry the
 * retired `cutRule`/`playoffHandling` keys, which never changed a score.
 */
export const PARTICIPANT_SCORING_SETTINGS_SCHEMAS = {
  GOLF_RELATIVE_TO_PAR_TOTAL: GolfRelativeToParTotalSettingsSchema,
  FINISH_POSITION_POINTS: FinishPositionPointsSettingsSchema,
  KNOCKOUT_ROUND_POINTS: KnockoutRoundPointsSettingsSchema,
} as const satisfies Record<ParticipantScoringDefinitionId, z.ZodType>;

/** One definition's settings, as its schema parses them. */
export type ParticipantScoringSettings<Id extends ParticipantScoringDefinitionId> = z.infer<
  (typeof PARTICIPANT_SCORING_SETTINGS_SCHEMAS)[Id]
>;

/**
 * A contest's scoring definition with the settings it was configured with: a participant
 * scoring rule's definition id and `config`, correlated, so a scoring family narrows on
 * `participantScoringDefinitionId` to read its own settings.
 */
export type ContestScoringSettings = {
  [Id in ParticipantScoringDefinitionId]: {
    participantScoringDefinitionId: Id;
    config: ParticipantScoringSettings<Id>;
  };
}[ParticipantScoringDefinitionId];

/**
 * A contest's scoring definition and settings as one schema, discriminated by the definition id:
 * what a commissioner sends and a template presets. Its parse is `ContestScoringSettings`.
 */
export const ContestScoringSettingsSchema = z.discriminatedUnion('participantScoringDefinitionId', [
  z.object({
    participantScoringDefinitionId: z.literal('GOLF_RELATIVE_TO_PAR_TOTAL'),
    config: PARTICIPANT_SCORING_SETTINGS_SCHEMAS.GOLF_RELATIVE_TO_PAR_TOTAL,
  }),
  z.object({
    participantScoringDefinitionId: z.literal('FINISH_POSITION_POINTS'),
    config: PARTICIPANT_SCORING_SETTINGS_SCHEMAS.FINISH_POSITION_POINTS,
  }),
  z.object({
    participantScoringDefinitionId: z.literal('KNOCKOUT_ROUND_POINTS'),
    config: PARTICIPANT_SCORING_SETTINGS_SCHEMAS.KNOCKOUT_ROUND_POINTS,
  }),
]).describe("A contest's participant scoring definition with its settings. The definition must be one the event's sport offers; omitted, the contest takes its template's preset or its sport's default.");

type SameType<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
// Compile-time proof that the schema above and `ContestScoringSettings` admit the same values: a
// definition added to the settings record and not to the schema fails the typecheck here.
export type SettingsSchemaMatchesType = AssertTrue<SameType<ContestScoringSettings, z.infer<typeof ContestScoringSettingsSchema>>>;

/**
 * A stored rule's definition id and config, read back. A row can name a definition the registry
 * no longer has (`DEFINITION_UNKNOWN`) or hold a config its definition's schema refuses
 * (`SETTINGS_INVALID`); either reads as a failed parse, never as a guessed value.
 */
export type ContestScoringSettingsParse =
  | { success: true; data: ContestScoringSettings }
  | {
    success: false;
    reason: 'DEFINITION_UNKNOWN' | 'SETTINGS_INVALID';
    /** The definition id as stored. */
    participantScoringDefinitionId: string;
  };

/** Reads a stored rule's definition id and `config` through the definition's settings schema. */
export function parseContestScoringSettings(
  participantScoringDefinitionId: string,
  config: unknown,
): ContestScoringSettingsParse {
  const id = ParticipantScoringDefinitionIdSchema.safeParse(participantScoringDefinitionId);
  if (!id.success) {
    return { success: false, reason: 'DEFINITION_UNKNOWN', participantScoringDefinitionId };
  }
  // Parsed as one value so the definition id and its settings stay correlated.
  const settings = ContestScoringSettingsSchema.safeParse({ participantScoringDefinitionId: id.data, config });
  return settings.success
    ? { success: true, data: settings.data }
    : { success: false, reason: 'SETTINGS_INVALID', participantScoringDefinitionId };
}

/**
 * Orders two raw scores best-first. This is the one place direction is
 * consulted: everything downstream reads the resulting position, which is
 * direction-free (1 is best in every sport). An unscored value sorts last in
 * both directions — "no score yet" is a display rule, not a merit rule.
 */
export function compareScores(
  direction: ScoreDirection,
  left: number | null,
  right: number | null,
): number {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return direction === 'LOWER_IS_BETTER' ? left - right : right - left;
}

/** A rank computed from a raw score: direction-free, 1 is best, ties share a position. */
export interface ScoreRank {
  position: number | null;
  /** The position as displayed, "T3" when tied; null when unranked. */
  displayPosition: string | null;
}

/**
 * How far an entry's tiebreaker guess is from the actual value, the key that orders entries tied
 * on score (#368): the closer guess ranks first. While the actual value is not known, or the
 * contest has no tiebreaker (`actual` null), every entry is at 0, so ties stay shared. An entry
 * with no guess is further than any guess. The one tiebreaker rule for every contest type.
 */
export function tiebreakerDistance(guess: number | null, actual: number | null): number {
  if (actual === null) return 0;
  return guess === null ? Number.POSITIVE_INFINITY : Math.abs(guess - actual);
}

/**
 * Orders two items on equal score by their tie order, lower first: a tiebreaker distance
 * (`tiebreakerDistance`), or the place an entry took in a contest's one event. 0 when equal.
 */
export function compareTieOrders(left: number, right: number): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/**
 * An item as `rankSortedStandings` ranks it: its score, and what orders it among equal scores,
 * lower first (`compareTieOrders`); 0 for every item where nothing breaks a tie.
 */
export interface RankableStanding {
  score: number | null;
  tieOrder: number;
}

/**
 * Standard competition ranking over standings already sorted best-first (`compareScores`, then
 * `compareTieOrders`): items equal on score and tie order share a position
 * and are shown as "T<n>", the next distinct item takes its index + 1 (1, T2, T2, 4), and an
 * unscored item is unranked. The one ranking rule for a contest's entries and an event's
 * participants alike. Standings that all have a score all get a place.
 */
export function rankSortedStandings(sorted: ReadonlyArray<RankableStanding & { score: number }>): Array<{ position: number; displayPosition: string }>;
export function rankSortedStandings(sorted: ReadonlyArray<RankableStanding>): ScoreRank[];
export function rankSortedStandings(sorted: ReadonlyArray<RankableStanding>): ScoreRank[] {
  const key = (standing: RankableStanding) => `${String(standing.score)}/${String(standing.tieOrder)}`;
  const counts = new Map<string, number>();
  for (const standing of sorted) {
    if (standing.score !== null) counts.set(key(standing), (counts.get(key(standing)) ?? 0) + 1);
  }
  let lastKey: string | null = null;
  let lastPosition = 0;
  return sorted.map((standing, index) => {
    if (standing.score === null) return { position: null, displayPosition: null };
    if (key(standing) !== lastKey) {
      lastKey = key(standing);
      lastPosition = index + 1;
    }
    return scoreRankOf(lastPosition, (counts.get(key(standing)) ?? 1) > 1);
  });
}

/** `rankSortedStandings` over plain scores, where nothing breaks a tie. */
export function rankSortedScores(sortedScores: ReadonlyArray<number | null>): ScoreRank[] {
  return rankSortedStandings(sortedScores.map((score) => ({ score, tieOrder: 0 })));
}

/** A place and how it is shown: `T3` when it is shared, `3` when it is not. */
export function scoreRankOf(position: number, tied: boolean): ScoreRank {
  return { position, displayPosition: tied ? `T${position}` : String(position) };
}

/**
 * The facts a tiebreaker's actual value is read from (#368): what the slot's event and its
 * tiebreaker Game state now. Each is null while not known, or where the reader has none: a roster
 * ranking has no tiebreaker Game, and a game ranking no field to par. A kind whose fact its reader
 * never has would leave every tie shared, so no contest is created with one (`tiebreakerKindIsRead`).
 */
export interface TiebreakerFacts {
  /** The event leader's total against par: the standing in first place (`winningScoreToPar`). */
  winningScoreToPar: number | null;
  /** The combined score of the slot's tiebreaker Game. */
  tiebreakerGameTotalPoints: number | null;
}

/**
 * The value a contest's tiebreaker guesses are measured against, by its kind (#368, #2018): the
 * same read for every sport and league. Null when the contest has no tiebreaker, or the value is
 * not known yet; tied entries then share their place.
 */
export function tiebreakerActual(tiebreaker: ContestTiebreaker | null, facts: TiebreakerFacts): number | null {
  if (tiebreaker === null) return null;
  switch (tiebreaker.kind) {
    case TiebreakerKind.WINNING_SCORE_TO_PAR:
      return facts.winningScoreToPar;
    case TiebreakerKind.GAME_TOTAL_POINTS:
      return facts.tiebreakerGameTotalPoints;
  }
}

/**
 * The winning score against par of an event's field: the first-place standing's total against
 * par, as the feed sends it, while the event plays and once it is over. Null while no standing is
 * in first place, or the family keeps no par. Golfers tied for first share one total.
 */
export function winningScoreToPar(standings: ReadonlyArray<Pick<SportEventParticipantStanding, 'position' | 'scoreToPar'> | null>): number | null {
  return standings.find((standing) => standing?.position === 1)?.scoreToPar ?? null;
}

/**
 * Whether a contest's ranking reads a tiebreaker of this kind (#2018): the winning score to par is
 * read by a roster ranking of a stroke-play field, and a game's total points by the pick'em and
 * bracket rankings, which have a tiebreaker Game. A survivor or squares ranking reads none. This
 * says which reader supplies which fact; the kind and range themselves are model rows.
 */
export function tiebreakerKindIsRead(kind: TiebreakerKind, contestType: ContestType, scoringFamily: ScoringFamily): boolean {
  switch (kind) {
    case TiebreakerKind.WINNING_SCORE_TO_PAR:
      return isRosterContestType(contestType) && scoringFamily === ScoringFamily.STROKE_PLAY;
    case TiebreakerKind.GAME_TOTAL_POINTS:
      return contestType === ContestType.PICK_EM || contestType === ContestType.BRACKET;
  }
}

/** Why a tiebreaker guess is refused (#2018): the contest has no tiebreaker, or the guess is outside its range. */
export type TiebreakerGuessIssue = 'NOT_TAKEN' | 'OUT_OF_RANGE';

/**
 * Whether a contest takes this tiebreaker guess: within its tiebreaker's range, inclusive. Null
 * (clearing the guess) is always taken. The one check every save of a guess makes, the same for
 * every sport and league; the range is the contest's, copied from its league's template.
 */
export function tiebreakerGuessIssue(tiebreaker: ContestTiebreaker | null, guess: number | null): TiebreakerGuessIssue | null {
  if (guess === null) return null;
  if (tiebreaker === null) return 'NOT_TAKEN';
  return guess < tiebreaker.min || guess > tiebreaker.max ? 'OUT_OF_RANGE' : null;
}

/**
 * A tiebreaker guess as words, by its kind (#2018): a winning score reads as a golf total does
 * ("E", "+3", "-12"), a game's total points as the number.
 */
export function formatTiebreakerGuess(kind: TiebreakerKind, guess: number): string {
  switch (kind) {
    case TiebreakerKind.WINNING_SCORE_TO_PAR:
      return formatStrokesToPar(guess);
    case TiebreakerKind.GAME_TOTAL_POINTS:
      return String(guess);
  }
}
