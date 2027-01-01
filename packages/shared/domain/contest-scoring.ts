import { z } from 'zod';

import { ContestType, formatStrokesToPar, GamePickBasis, GameSideStatus, ScoringDefinition, ScoringFamily, TiebreakerKind, type AssertTrue } from '@poolmaster/contract';
import { isRosterContestType } from './contest-validity';
import type { ContestTypeDefinition } from './contest-type-definition';
import type { ContestTiebreaker } from './contest-management-types';
import type { SportEventParticipantStanding } from './sport-catalog-types';

/**
 * The scoring definitions that score each participant an entry picks (#2018): a roster contest's
 * and a bracket's. Each has a direction, a unit and a format below, and its settings. The others
 * (`CORRECT_PICK`, `SQUARES_PERIOD_WIN`) score a prediction or a box, by their own engines. The
 * exhaustive `PARTICIPANT_SCORING_DEFINITIONS` record means a definition added here fails the
 * build until its direction, unit and format are declared.
 */
export const ParticipantScoringDefinitionIdSchema = z.enum([
  ScoringDefinition.STROKES_TO_PAR_TOTAL,
  ScoringDefinition.FINISH_POSITION_POINTS,
  ScoringDefinition.KNOCKOUT_ROUND_POINTS,
  ScoringDefinition.COMPOSITE_TOTAL,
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
   * (#248 deleted `displayType`/`displayValue`): a client reads the definition off the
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

/**
 * Exhaustive over the definition ids (`satisfies`), and typed per id, so a caller naming one
 * definition gets its own formatters: the to-par total always formats rounds.
 */
export const PARTICIPANT_SCORING_DEFINITIONS = {
  STROKES_TO_PAR_TOTAL: {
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
   * Finish position (#622): the points a runner's finishing place earns from the contest's place
   * points, more is better. A race has one result, so there is no per-round score.
   */
  FINISH_POSITION_POINTS: {
    direction: 'HIGHER_IS_BETTER',
    unit: 'POINTS',
    format: (value: number): string => String(value),
    formatRound: null,
  },
  /**
   * Knockout round points (#699): what each round a team wins a match in is worth, plus an upset
   * bonus when the contest has one, more is better. A match is one result, not round scores.
   */
  KNOCKOUT_ROUND_POINTS: {
    direction: 'HIGHER_IS_BETTER',
    unit: 'POINTS',
    format: (value: number): string => String(value),
    formatRound: null,
  },
  /**
   * Composite total (#2030): a picked player's composite scores, under the contest's scoring
   * profile, summed over the covered Games their team plays, more is better. A Game is one stat
   * line, not round scores.
   */
  COMPOSITE_TOTAL: {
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

/**
 * The limits of each setting a commissioner may change (#2018), one place for the server's checks
 * and for what the API tells a form: the web holds no scoring numbers of its own.
 */
export const CONTEST_SCORING_BOUNDS = {
  unplayedRoundToPar: { min: 0, max: 20 },
  finishPlaces: { min: 1, max: 50 },
  placePoints: { min: 0, max: 1000 },
  didNotFinishPoints: { min: 0, max: 1000 },
  pointsPerWin: { min: 1, max: 1000 },
  // 4 covers every real rule, and keeps the largest bracket total within a stored score's int4.
  roundMultiplier: { min: 1, max: 4 },
  upsetBonusPerSeed: { min: 0, max: 100 },
} as const satisfies Record<string, { min: number; max: number }>;

/** The scoring bounds as plain data, a copy a response can carry. */
export function contestScoringBounds(): { [Setting in keyof typeof CONTEST_SCORING_BOUNDS]: { min: number; max: number } } {
  return {
    unplayedRoundToPar: { ...CONTEST_SCORING_BOUNDS.unplayedRoundToPar },
    finishPlaces: { ...CONTEST_SCORING_BOUNDS.finishPlaces },
    placePoints: { ...CONTEST_SCORING_BOUNDS.placePoints },
    didNotFinishPoints: { ...CONTEST_SCORING_BOUNDS.didNotFinishPoints },
    pointsPerWin: { ...CONTEST_SCORING_BOUNDS.pointsPerWin },
    roundMultiplier: { ...CONTEST_SCORING_BOUNDS.roundMultiplier },
    upsetBonusPerSeed: { ...CONTEST_SCORING_BOUNDS.upsetBonusPerSeed },
  };
}

const bounded = (bounds: { min: number; max: number }) => z.number().int().min(bounds.min).max(bounds.max);

/** The points one finishing place scores (#2018): place 1 is the winner. */
const FinishPlacePointsSchema = z.object({
  place: bounded({ min: 1, max: CONTEST_SCORING_BOUNDS.finishPlaces.max }).describe('The finishing place, 1 the winner.'),
  points: bounded(CONTEST_SCORING_BOUNDS.placePoints).describe('What that place scores.'),
}).describe('The points one finishing place scores.');
export type FinishPlacePoints = z.infer<typeof FinishPlacePointsSchema>;

/**
 * A finish-position contest's settings (#622, #2018): what each place scores, places 1 to n each
 * once, a better place never scoring fewer points than a worse one; a place beyond them scores 0.
 * A runner that did not finish, was disqualified or did not start scores `didNotFinishPoints`.
 */
export const FinishPositionPointsSettingsSchema = z.object({
  places: z.array(FinishPlacePointsSchema)
    .min(CONTEST_SCORING_BOUNDS.finishPlaces.min)
    .max(CONTEST_SCORING_BOUNDS.finishPlaces.max)
    .refine(
      (places) => places.every((row, index) => row.place === index + 1),
      { error: 'The places must be 1, 2, 3 and so on, each once, in order.' },
    )
    .refine(
      (places) => places.every((row, index) => {
        const better = places[index - 1];
        return better === undefined || row.points <= better.points;
      }),
      { error: 'A better finishing place cannot score fewer points than a worse one.' },
    )
    .describe(`What each finishing place scores, place 1 first and each place once, at most ${CONTEST_SCORING_BOUNDS.finishPlaces.max} places. Never increasing. A place beyond them scores 0. Win / Place / Show is 5, 3, 1.`),
  didNotFinishPoints: bounded(CONTEST_SCORING_BOUNDS.didNotFinishPoints)
    .describe('What a runner scores when it did not finish, was disqualified or did not start (including one scratched after picks closed). Usually 0.'),
}).describe('Finish-position points settings: what each place scores and the "did not finish" value.');
export type FinishPositionPointsSettings = z.infer<typeof FinishPositionPointsSettingsSchema>;

/**
 * A knockout contest's settings (#699, #2018): a win in the contest's round n, n counting the
 * rounds it covers in play order, scores `pointsPerWin × roundMultiplier^(n−1)`; a win by a worse
 * seed adds `upsetBonusPerSeed` for each seed of difference. A bye counts as a win (#2170): a team
 * placed straight into a later round scores each skipped round once that round is decided, with
 * no upset bonus.
 */
export const KnockoutRoundPointsSettingsSchema = z.object({
  pointsPerWin: bounded(CONTEST_SCORING_BOUNDS.pointsPerWin)
    .describe('What a win in the contest\'s first covered round scores.'),
  roundMultiplier: bounded(CONTEST_SCORING_BOUNDS.roundMultiplier)
    .describe('What each later round multiplies a win by: 2 doubles it each round (1, 2, 4, 8), 1 scores every round the same.'),
  upsetBonusPerSeed: bounded(CONTEST_SCORING_BOUNDS.upsetBonusPerSeed)
    .describe('What each seed of difference adds when a worse seed (a higher number) beats a better one; 0 is no bonus. An unseeded team counts as the field\'s worst seed.'),
  nonKnockoutPointsPerWin: bounded(CONTEST_SCORING_BOUNDS.pointsPerWin).nullable().optional()
    .describe('What a win scores in a covered slot played before any knockout round: a week of a regular season, a tournament\'s group matchday (#2971). A third-place play-off scores nothing. The knockout rounds score as they always do, from pointsPerWin in the first covered knockout round. Null, such a slot scores nothing. A request that leaves it out keeps what the contest or its setup has.'),
}).describe('Knockout round-points settings: what a win scores, how it grows each round, the upset bonus, and what a win before the knockout rounds scores.');
export type KnockoutRoundPointsSettings = z.infer<typeof KnockoutRoundPointsSettingsSchema>;

/**
 * A to-par contest's settings: what each round a golfer did not play (a missed cut, a withdrawal,
 * no score once the field moved past it) adds to their contest to-par. A fixed number against
 * par, never read off a course's par: +8 is the usual rule, an 80 on a par 72.
 */
const StrokesToParTotalSettingsSchema = z.object({
  unplayedRoundToPar: bounded(CONTEST_SCORING_BOUNDS.unplayedRoundToPar)
    .describe(`What each round a golfer did not play (missed cut, withdrawal, or no score once the field moved past it) adds to their contest score, in strokes over par, ${CONTEST_SCORING_BOUNDS.unplayedRoundToPar.min} to ${CONTEST_SCORING_BOUNDS.unplayedRoundToPar.max}. 8 is the usual rule.`),
}).describe('To-par total settings: what an unplayed round scores against par.');
export type StrokesToParTotalSettings = z.infer<typeof StrokesToParTotalSettingsSchema>;

/**
 * A composite total's settings (#2030): none. What each stat is worth is the contest's scoring
 * profile (`Contest.platformScoringProfileId`, copied from its league at creation), not a setting.
 */
const CompositeTotalSettingsSchema = z.object({}).describe('Composite total settings: none. The contest\'s scoring profile weighs each stat.');
export type CompositeTotalSettings = z.infer<typeof CompositeTotalSettingsSchema>;

/** Each participant scoring definition's settings schema; exhaustive, so a new definition declares its settings. */
export const PARTICIPANT_SCORING_SETTINGS_SCHEMAS = {
  STROKES_TO_PAR_TOTAL: StrokesToParTotalSettingsSchema,
  FINISH_POSITION_POINTS: FinishPositionPointsSettingsSchema,
  KNOCKOUT_ROUND_POINTS: KnockoutRoundPointsSettingsSchema,
  COMPOSITE_TOTAL: CompositeTotalSettingsSchema,
} as const satisfies Record<ParticipantScoringDefinitionId, z.ZodType>;

/** One definition's settings, as its schema parses them. */
export type ParticipantScoringSettings<Id extends ParticipantScoringDefinitionId> = z.infer<
  (typeof PARTICIPANT_SCORING_SETTINGS_SCHEMAS)[Id]
>;

/**
 * A participant-scored contest's definition with its settings, correlated, so a scoring family
 * narrows on `scoringDefinition` to read its own settings: what a commissioner sends, a template
 * presets, and a roster or bracket contest stores.
 */
export type ContestScoringSettings = {
  [Id in ParticipantScoringDefinitionId]: {
    scoringDefinition: Id;
    settings: ParticipantScoringSettings<Id>;
  };
}[ParticipantScoringDefinitionId];

/** `ContestScoringSettings` as one schema, discriminated by the definition. */
export const ContestScoringSettingsSchema = z.discriminatedUnion('scoringDefinition', [
  z.object({
    scoringDefinition: z.literal(ScoringDefinition.STROKES_TO_PAR_TOTAL),
    settings: StrokesToParTotalSettingsSchema,
  }),
  z.object({
    scoringDefinition: z.literal(ScoringDefinition.FINISH_POSITION_POINTS),
    settings: FinishPositionPointsSettingsSchema,
  }),
  z.object({
    scoringDefinition: z.literal(ScoringDefinition.KNOCKOUT_ROUND_POINTS),
    settings: KnockoutRoundPointsSettingsSchema,
  }),
  z.object({
    scoringDefinition: z.literal(ScoringDefinition.COMPOSITE_TOTAL),
    settings: CompositeTotalSettingsSchema,
  }),
]).describe("A contest's participant scoring definition with its settings. The definition must be the one the contest's setup scores by; omitted, the contest takes its setup's settings.");

type SameType<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
// Compile-time proof that the schema above and `ContestScoringSettings` admit the same values: a
// definition added to the settings record and not to the schema fails the typecheck here.
export type SettingsSchemaMatchesType = AssertTrue<SameType<ContestScoringSettings, z.infer<typeof ContestScoringSettingsSchema>>>;

/**
 * A pick'em's settings (#720, #2018): what a correct pick scores (times its confidence in a
 * confidence pool), and what a correct pick names, the game's winner or the team that covers its
 * spread. A pick'em has no round multiplier: no stored order numbers its weeks.
 */
export const CorrectPickSettingsSchema = z.object({
  pointsPerWin: bounded(CONTEST_SCORING_BOUNDS.pointsPerWin)
    .describe('What a correct pick scores; in a confidence pool, times the pick\'s confidence.'),
  pickBasis: z.enum(GamePickBasis)
    .describe('STRAIGHT_UP: a pick names the game\'s winner. AGAINST_THE_SPREAD: it names the team that covers the spread, and a game that lands exactly on the spread (a push) scores nothing. Only a setup scored against the spread offers it (422 CONTEST_SPREAD_NOT_OFFERED).'),
}).describe('Pick\'em settings: what a correct pick scores and what it names.');
export type CorrectPickSettings = z.infer<typeof CorrectPickSettingsSchema>;

/** A pick'em's scoring: correct picks, with its settings. */
const PickEmScoringSchema = z.object({
  scoringDefinition: z.literal(ScoringDefinition.CORRECT_PICK),
  settings: CorrectPickSettingsSchema,
}).describe('A pick\'em\'s scoring: correct picks, with what one scores and names.');
export type PickEmScoring = z.infer<typeof PickEmScoringSchema>;

/**
 * Scoring a commissioner may send (#2018): a participant-scored contest's settings or a pick'em's.
 * Its definition must be the contest's setup's.
 */
export const ContestScoringRequestSchema = z.discriminatedUnion('scoringDefinition', [
  ...ContestScoringSettingsSchema.options,
  PickEmScoringSchema,
]).describe("A contest's scoring definition with its settings: a participant-scored contest's, or a pick'em's. The definition must be the one the contest's setup scores by; omitted, the contest takes its setup's settings.");
export type ContestScoringRequest = z.infer<typeof ContestScoringRequestSchema>;

/**
 * How a contest or template scores (#2018): a participant-scored definition with its settings; a
 * prediction's correct pick, with a pick'em's settings, or none for a survivor, which scores
 * survival, not points; or a squares box's period win, which takes no settings.
 */
export type ContestScoring =
  | ContestScoringSettings
  | { scoringDefinition: typeof ScoringDefinition.CORRECT_PICK; settings: CorrectPickSettings | null }
  | { scoringDefinition: typeof ScoringDefinition.SQUARES_PERIOD_WIN };

/** Whether a contest's scoring is a pick'em's: correct picks with settings. */
export function isPickEmScoring(scoring: ContestScoring): scoring is PickEmScoring {
  return scoring.scoringDefinition === ScoringDefinition.CORRECT_PICK && scoring.settings !== null;
}

/**
 * Whether a contest's game picks count against the spread or straight up (#720, #2018): its
 * pick'em settings' pick basis; every other contest's picks are straight up.
 */
export function contestPickBasis(scoring: ContestScoring): GamePickBasis {
  return isPickEmScoring(scoring) ? scoring.settings.pickBasis : GamePickBasis.STRAIGHT_UP;
}

/** Whether a contest's scoring scores each participant an entry picks, with settings. */
export function isParticipantScoring(scoring: ContestScoring): scoring is ContestScoringSettings {
  return isParticipantScoringDefinition(scoring.scoringDefinition);
}

/** Whether the definition scores participants, so its totals have a format of their own: every one but a correct pick and a squares box. */
export function isParticipantScoringDefinition(definition: ScoringDefinition): definition is ParticipantScoringDefinitionId {
  return definition !== ScoringDefinition.CORRECT_PICK && definition !== ScoringDefinition.SQUARES_PERIOD_WIN;
}

/** What a knockout win in the contest's round `n` (1 its first covered round) scores, before any upset bonus. */
export function knockoutRoundPoints(settings: KnockoutRoundPointsSettings, roundNumber: number): number {
  return settings.pointsPerWin * settings.roundMultiplier ** (roundNumber - 1);
}

/**
 * A sent scoring with the one setting a request may leave out taken from the stored scoring
 * (#2971): `nonKnockoutPointsPerWin` is the setup's choice, which a commissioner's form does not
 * send, so a request without it keeps it; one that sends it, null included, sets it.
 */
export function keepingUnsentSettings(sent: ContestScoringSettings, stored: ContestScoring): ContestScoringSettings {
  if (sent.scoringDefinition !== ScoringDefinition.KNOCKOUT_ROUND_POINTS || stored.scoringDefinition !== ScoringDefinition.KNOCKOUT_ROUND_POINTS) return sent;
  if (sent.settings.nonKnockoutPointsPerWin !== undefined) return sent;
  return { ...sent, settings: { ...sent.settings, nonKnockoutPointsPerWin: nonKnockoutWinPoints(stored.settings) } };
}

/** What a win scores in a covered slot played before any knockout round (`SlotKindDefinition.playsBeforeKnockoutRounds`, #2971); null when such a slot scores nothing. */
export function nonKnockoutWinPoints(settings: KnockoutRoundPointsSettings): number | null {
  return settings.nonKnockoutPointsPerWin ?? null;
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
export function scoreRankOf(position: number, tied: boolean): ScoreRank & { position: number; displayPosition: string } {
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
export function tiebreakerKindIsRead(kind: TiebreakerKind, typeDefinition: ContestTypeDefinition, scoringFamily: ScoringFamily): boolean {
  switch (kind) {
    case TiebreakerKind.WINNING_SCORE_TO_PAR:
      return isRosterContestType(typeDefinition) && scoringFamily === ScoringFamily.STROKE_PLAY;
    case TiebreakerKind.GAME_TOTAL_POINTS:
      return typeDefinition.code === ContestType.PICK_EM || typeDefinition.code === ContestType.BRACKET;
  }
}

/** Why a tiebreaker guess is refused (#2018): the contest has no tiebreaker, or the guess is outside its range. */
export type TiebreakerGuessIssue = 'NOT_TAKEN' | 'OUT_OF_RANGE';

/**
 * Whether a contest takes this tiebreaker guess: within its tiebreaker's range, inclusive. Null
 * (no guess) breaks neither rule here; whether a guess may be cleared is its writer's to say, and a
 * roster entry's edit refuses it before asking this (#4323). The one check every save of a guess makes, the same for
 * every sport and league; the range is the contest's, copied from its league's template.
 */
export function tiebreakerGuessIssue(tiebreaker: ContestTiebreaker | null, guess: number | null): TiebreakerGuessIssue | null {
  if (guess === null) return null;
  if (tiebreaker === null) return 'NOT_TAKEN';
  return guess < tiebreaker.min || guess > tiebreaker.max ? 'OUT_OF_RANGE' : null;
}

export type ContestScoringResolutionFailure = 'CONFIGURATION_MISSING' | 'NOT_PARTICIPANT_SCORED';
