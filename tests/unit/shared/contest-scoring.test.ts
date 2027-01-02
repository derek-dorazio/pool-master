import {
  compareScores,
  compareTieOrders,
  CONTEST_SCORING_BOUNDS,
  ContestRulesRequestSchema,
  ContestScoringSettingsSchema,
  FinishPositionPointsSettingsSchema,
  KnockoutRoundPointsSettingsSchema,
  PARTICIPANT_SCORING_DEFINITIONS,
  PARTICIPANT_SCORING_SETTINGS_SCHEMAS,
  contestScoringBounds,
  isParticipantScoring,
  contestPickBasis,
  CorrectPickSettingsSchema,
  knockoutRoundPoints,
  keepingUnsentSettings,
  nonKnockoutWinPoints,
  rankSortedScores,
  rankSortedStandings,
  rankTallies,
  formatTiebreakerGuess,
  tiebreakerActual,
  tiebreakerDistance,
  tiebreakerGuessIssue,
  TiebreakerKind,
  tiebreakerKindIsRead,
  winningScoreToPar,
  ContestType,
  ScoringFamily,
} from '@poolmaster/shared/domain';
import { typeDefinitionOf } from '../../support/contest-type-definitions';
import { scoringFamilyDefinitions } from '../../support/scoring-family-definitions';

describe('participant scoring definitions', () => {
  it('declares golf stroke play lower-is-better and renders level par as "E"', () => {
    const definition = PARTICIPANT_SCORING_DEFINITIONS.STROKES_TO_PAR_TOTAL;

    expect(definition.direction).toBe('LOWER_IS_BETTER');
    expect([-3, 0, 4].map(definition.format)).toEqual(['-3', 'E', '+4']);
  });

  // #248 — the rule `displayType`/`displayValue` used to carry, now the registry's.
  describe('formatRound (golf)', () => {
    const { formatRound } = PARTICIPANT_SCORING_DEFINITIONS.STROKES_TO_PAR_TOTAL;

    it('renders a round the golfer finished as its strokes', () => {
      expect(formatRound({ status: 'FINISHED', strokes: 69, scoreToPar: -3 })).toBe('69');
    });

    it('renders a round the golfer is still playing (no side status yet) against par, with level par as "E"', () => {
      expect(formatRound({ status: null, strokes: 47, scoreToPar: -2 })).toBe('-2');
      expect(formatRound({ status: null, strokes: 36, scoreToPar: 0 })).toBe('E');
      expect(formatRound({ status: null, strokes: 40, scoreToPar: 3 })).toBe('+3');
    });

    it('renders a round that ended short of its last hole (a withdrawal or a disqualification) against par', () => {
      expect(formatRound({ status: 'DID_NOT_FINISH', strokes: 40, scoreToPar: 1 })).toBe('+1');
      expect(formatRound({ status: 'DISQUALIFIED', strokes: 78, scoreToPar: 6 })).toBe('+6');
    });
  });
});

describe('compareScores', () => {
  it('orders the lowest score first when lower is better, and the highest first when higher is better', () => {
    const scores = [2, -1, 5];

    expect([...scores].sort((l, r) => compareScores('LOWER_IS_BETTER', l, r))).toEqual([-1, 2, 5]);
    expect([...scores].sort((l, r) => compareScores('HIGHER_IS_BETTER', l, r))).toEqual([5, 2, -1]);
  });

  it('sorts an unscored value last in both directions', () => {
    const scores = [null, 3, 1];

    expect([...scores].sort((l, r) => compareScores('LOWER_IS_BETTER', l, r))).toEqual([1, 3, null]);
    expect([...scores].sort((l, r) => compareScores('HIGHER_IS_BETTER', l, r))).toEqual([3, 1, null]);
  });

  it('puts a scored value ahead of an unscored one whichever side each is on, and holds two unscored values equal', () => {
    expect(compareScores('LOWER_IS_BETTER', 3, null)).toBe(-1);
    expect(compareScores('LOWER_IS_BETTER', null, 3)).toBe(1);
    expect(compareScores('HIGHER_IS_BETTER', null, null)).toBe(0);
  });
});

describe('compareTieOrders', () => {
  it('puts the lower tie order first whichever side it is on, and holds equal ones equal', () => {
    expect(compareTieOrders(1, 2)).toBe(-1);
    expect(compareTieOrders(2, 1)).toBe(1);
    expect(compareTieOrders(2, 2)).toBe(0);
  });
});

// #246 — the one ranking rule, shared by contest entries and event participants.
describe('rankSortedScores', () => {
  it('gives tied scores one position shown as "T<n>", and the next score its index + 1', () => {
    expect(rankSortedScores([-5, -2, -2, 1, 1, 1, 4])).toEqual([
      { position: 1, displayPosition: '1' },
      { position: 2, displayPosition: 'T2' },
      { position: 2, displayPosition: 'T2' },
      { position: 4, displayPosition: 'T4' },
      { position: 4, displayPosition: 'T4' },
      { position: 4, displayPosition: 'T4' },
      { position: 7, displayPosition: '7' },
    ]);
  });

  it('leaves unscored items unranked', () => {
    expect(rankSortedScores([3, null, null])).toEqual([
      { position: 1, displayPosition: '1' },
      { position: null, displayPosition: null },
      { position: null, displayPosition: null },
    ]);
  });
});

describe('rankTallies, the ranker for anything ranked by a comparison (#2632)', () => {
  it('ranks squares entries by boxes won, more first, entries on the same count sharing the place as "T<n>" and the next count taking its index + 1', () => {
    const won = [{ entryId: 'a', score: 1 }, { entryId: 'b', score: 3 }, { entryId: 'c', score: 1 }, { entryId: 'd', score: 0 }];
    expect(rankTallies(won, (left, right) => right.score - left.score).map(({ entryId, position, tied, displayPosition }) => [entryId, position, tied, displayPosition]))
      .toEqual([['b', 1, false, '1'], ['a', 2, true, 'T2'], ['c', 2, true, 'T2'], ['d', 4, false, '4']]);
  });

  it('ranks a survivor season by still in, then lives left, then weeks survived, keeping entry order among entries alike', () => {
    const entries = [
      { entry: 1, alive: false, livesLeft: 0, weeksSurvived: 2 },
      { entry: 2, alive: true, livesLeft: 1, weeksSurvived: 3 },
      { entry: 3, alive: true, livesLeft: 2, weeksSurvived: 3 },
      { entry: 4, alive: true, livesLeft: 1, weeksSurvived: 3 },
      { entry: 5, alive: false, livesLeft: 0, weeksSurvived: 2 },
    ];
    const better = (left: (typeof entries)[number], right: (typeof entries)[number]) =>
      Number(right.alive) - Number(left.alive) || right.livesLeft - left.livesLeft || right.weeksSurvived - left.weeksSurvived;
    expect(rankTallies(entries, better).map(({ entry, displayPosition }) => [entry, displayPosition]))
      .toEqual([[3, '1'], [2, 'T2'], [4, 'T2'], [1, 'T4'], [5, 'T4']]);
  });
});

describe('participant scoring settings', () => {
  it('declares a settings schema for every scoring definition, and no schema for an id that is not one', () => {
    expect(Object.keys(PARTICIPANT_SCORING_SETTINGS_SCHEMAS).sort()).toEqual(Object.keys(PARTICIPANT_SCORING_DEFINITIONS).sort());
  });

  it('reads golf\'s to-par total settings as their unplayed-round score', () => {
    expect(ContestScoringSettingsSchema.parse({ scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } }))
      .toEqual({ scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } });
  });

  it.each([
    ['no unplayed-round score', {}],
    ['an unplayed-round score below the lowest bound', { unplayedRoundToPar: CONTEST_SCORING_BOUNDS.unplayedRoundToPar.min - 1 }],
    ['an unplayed-round score above the highest bound', { unplayedRoundToPar: CONTEST_SCORING_BOUNDS.unplayedRoundToPar.max + 1 }],
    ['a fractional unplayed-round score', { unplayedRoundToPar: 8.5 }],
  ])('refuses golf settings with %s', (_label, settings) => {
    expect(ContestScoringSettingsSchema.safeParse({ scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings }).success).toBe(false);
  });

  it('refuses a definition that takes no settings, or none the registry knows', () => {
    expect(ContestScoringSettingsSchema.safeParse({ scoringDefinition: 'CORRECT_PICK', settings: {} }).success).toBe(false);
    expect(ContestScoringSettingsSchema.safeParse({ scoringDefinition: 'STABLEFORD_POINTS', settings: {} }).success).toBe(false);
  });

  it('tells a form each setting\'s bounds as a copy, so a caller changing it cannot move the server\'s', () => {
    const bounds = contestScoringBounds();
    bounds.pointsPerWin.max = 1;

    expect(contestScoringBounds()).toEqual(CONTEST_SCORING_BOUNDS);
  });
});

describe('knockout round points', () => {
  it('scores a win in round n the points per win times the multiplier to the power n - 1', () => {
    const doubling = { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 };
    const flat = { pointsPerWin: 10, roundMultiplier: 1, upsetBonusPerSeed: 0 };

    expect([1, 2, 3, 4].map((round) => knockoutRoundPoints(doubling, round))).toEqual([1, 2, 4, 8]);
    expect([1, 6].map((round) => knockoutRoundPoints(flat, round))).toEqual([10, 10]);
  });

  it('keeps the largest bracket total the bounds allow within a stored score\'s int4: an eight-round, 256-team bracket at every maximum, each pick won by the worst seed', () => {
    const rounds = 8;
    const fieldSize = 2 ** rounds;
    const largest = {
      pointsPerWin: CONTEST_SCORING_BOUNDS.pointsPerWin.max,
      roundMultiplier: CONTEST_SCORING_BOUNDS.roundMultiplier.max,
      upsetBonusPerSeed: CONTEST_SCORING_BOUNDS.upsetBonusPerSeed.max,
    };
    // Round n has fieldSize / 2^n games; each correct pick scores its round's points plus the
    // largest upset bonus a field of this size allows (the last seed beating the first).
    const total = Array.from({ length: rounds }, (_, index) => index + 1).reduce((sum, round) => sum
      + (fieldSize / 2 ** round) * (knockoutRoundPoints(largest, round) + largest.upsetBonusPerSeed * (fieldSize - 1)), 0);

    expect(total).toBeLessThan(2 ** 31 - 1);
  });

  it.each([
    ['no points for a win', { pointsPerWin: 0, roundMultiplier: 2, upsetBonusPerSeed: 0 }],
    ['a multiplier that shrinks the points', { pointsPerWin: 1, roundMultiplier: 0, upsetBonusPerSeed: 0 }],
    ['a negative upset bonus', { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: -1 }],
    ['a fractional multiplier', { pointsPerWin: 1, roundMultiplier: 1.5, upsetBonusPerSeed: 0 }],
  ])('refuses knockout settings with %s', (_label, settings) => {
    expect(KnockoutRoundPointsSettingsSchema.safeParse(settings).success).toBe(false);
  });

  it('reads a contest\'s pick basis from its pick\'em settings, and every other contest\'s, a survivor\'s included, as straight up', () => {
    expect(contestPickBasis({ scoringDefinition: 'CORRECT_PICK', settings: { pointsPerWin: 1, pickBasis: 'AGAINST_THE_SPREAD' } })).toBe('AGAINST_THE_SPREAD');
    expect(contestPickBasis({ scoringDefinition: 'CORRECT_PICK', settings: { pointsPerWin: 1, pickBasis: 'STRAIGHT_UP' } })).toBe('STRAIGHT_UP');
    expect(contestPickBasis({ scoringDefinition: 'CORRECT_PICK', settings: null })).toBe('STRAIGHT_UP');
    expect(contestPickBasis({ scoringDefinition: 'KNOCKOUT_ROUND_POINTS', settings: { pointsPerWin: 1, roundMultiplier: 1, upsetBonusPerSeed: 0 } })).toBe('STRAIGHT_UP');
  });

  it('takes pick\'em settings of a whole number of points per win of at least 1 and a known pick basis', () => {
    expect(CorrectPickSettingsSchema.safeParse({ pointsPerWin: 1, pickBasis: 'AGAINST_THE_SPREAD' }).success).toBe(true);
    expect(CorrectPickSettingsSchema.safeParse({ pointsPerWin: 0, pickBasis: 'STRAIGHT_UP' }).success).toBe(false);
    expect(CorrectPickSettingsSchema.safeParse({ pointsPerWin: 1.5, pickBasis: 'STRAIGHT_UP' }).success).toBe(false);
    expect(CorrectPickSettingsSchema.safeParse({ pointsPerWin: 1, pickBasis: 'MONEYLINE' }).success).toBe(false);
  });

  it('scores correct picks and squares period wins with no settings, and only the others as participant scoring', () => {
    expect(isParticipantScoring({ scoringDefinition: 'CORRECT_PICK', settings: null })).toBe(false);
    expect(isParticipantScoring({ scoringDefinition: 'CORRECT_PICK', settings: { pointsPerWin: 1, pickBasis: 'STRAIGHT_UP' } })).toBe(false);
    expect(isParticipantScoring({ scoringDefinition: 'SQUARES_PERIOD_WIN' })).toBe(false);
    expect(isParticipantScoring({ scoringDefinition: 'KNOCKOUT_ROUND_POINTS', settings: { pointsPerWin: 1, roundMultiplier: 1, upsetBonusPerSeed: 0 } })).toBe(true);
  });
});

describe('points for a win before the knockout rounds (#2971)', () => {
  const knockoutPoints = (nonKnockoutPointsPerWin?: number | null) => ({
    scoringDefinition: 'KNOCKOUT_ROUND_POINTS' as const,
    settings: { pointsPerWin: 2, roundMultiplier: 2, upsetBonusPerSeed: 0, ...(nonKnockoutPointsPerWin === undefined ? {} : { nonKnockoutPointsPerWin }) },
  });

  it('reads the setting as null where it is left out or null, and as its number where set', () => {
    expect([nonKnockoutWinPoints(knockoutPoints().settings), nonKnockoutWinPoints(knockoutPoints(null).settings), nonKnockoutWinPoints(knockoutPoints(1).settings)]).toEqual([null, null, 1]);
  });

  it('leaves the knockout rounds\' own values as they are: the first covered knockout round scores the points per win', () => {
    expect([1, 2, 3].map((round) => knockoutRoundPoints(knockoutPoints(1).settings, round))).toEqual([2, 4, 8]);
  });

  it('accepts whole points from 1 up and null, and refuses 0, a negative and a fraction', () => {
    const parses = (value: unknown) => KnockoutRoundPointsSettingsSchema.safeParse({ pointsPerWin: 1, roundMultiplier: 1, upsetBonusPerSeed: 0, nonKnockoutPointsPerWin: value }).success;

    expect([parses(1), parses(5), parses(null)]).toEqual([true, true, true]);
    expect([parses(0), parses(-1), parses(1.5)]).toEqual([false, false, false]);
  });

  it('keeps the stored setting where a request leaves it out, and takes the sent one, null included, where it does not', () => {
    expect(keepingUnsentSettings(knockoutPoints(), knockoutPoints(1))).toEqual(knockoutPoints(1));
    expect(keepingUnsentSettings(knockoutPoints(), knockoutPoints())).toEqual(knockoutPoints(null));
    expect(keepingUnsentSettings(knockoutPoints(null), knockoutPoints(1))).toEqual(knockoutPoints(null));
    expect(keepingUnsentSettings(knockoutPoints(3), knockoutPoints(1))).toEqual(knockoutPoints(3));
  });

  it('returns a sent scoring of another definition, or one replacing another definition, as sent', () => {
    const finish = { scoringDefinition: 'FINISH_POSITION_POINTS' as const, settings: { places: [{ place: 1, points: 10 }], didNotFinishPoints: 0 } };

    expect(keepingUnsentSettings(finish, knockoutPoints(1))).toBe(finish);
    expect(keepingUnsentSettings(knockoutPoints(), finish)).toEqual(knockoutPoints());
  });
});

describe('finish-position points', () => {
  it('declares finish-position points higher-is-better in points, with no per-round format', () => {
    const definition = PARTICIPANT_SCORING_DEFINITIONS.FINISH_POSITION_POINTS;

    expect(definition.direction).toBe('HIGHER_IS_BETTER');
    expect(definition.unit).toBe('POINTS');
    expect([0, 5, 25].map(definition.format)).toEqual(['0', '5', '25']);
    expect(definition.formatRound).toBeNull();
  });

  it('accepts Win / Place / Show and places with zeros and equal points', () => {
    expect(FinishPositionPointsSettingsSchema.safeParse({ places: [{ place: 1, points: 5 }, { place: 2, points: 3 }, { place: 3, points: 1 }], didNotFinishPoints: 0 }).success).toBe(true);
    expect(FinishPositionPointsSettingsSchema.safeParse({ places: [{ place: 1, points: 10 }, { place: 2, points: 10 }, { place: 3, points: 0 }], didNotFinishPoints: 2 }).success).toBe(true);
  });

  it.each([
    ['no places', { places: [], didNotFinishPoints: 0 }],
    ['a negative place value', { places: [{ place: 1, points: 5 }, { place: 2, points: -1 }], didNotFinishPoints: 0 }],
    ['a fractional place value', { places: [{ place: 1, points: 5 }, { place: 2, points: 2.5 }], didNotFinishPoints: 0 }],
    ['a worse place scoring more than a better one', { places: [{ place: 1, points: 3 }, { place: 2, points: 5 }, { place: 3, points: 1 }], didNotFinishPoints: 0 }],
    ['a place skipped', { places: [{ place: 1, points: 5 }, { place: 3, points: 1 }], didNotFinishPoints: 0 }],
    ['more places than the bounds allow', { places: Array.from({ length: CONTEST_SCORING_BOUNDS.finishPlaces.max + 1 }, (_, index) => ({ place: index + 1, points: 1 })), didNotFinishPoints: 0 }],
    ['negative did-not-finish points', { places: [{ place: 1, points: 5 }, { place: 2, points: 3 }, { place: 3, points: 1 }], didNotFinishPoints: -1 }],
    ['no did-not-finish points', { places: [{ place: 1, points: 5 }] }],
  ])('refuses settings with %s', (_label, settings) => {
    expect(FinishPositionPointsSettingsSchema.safeParse(settings).success).toBe(false);
  });

  it('lets a commissioner\'s contest rules carry finish-position scoring and refuses scoring settings that do not match their definition', () => {
    const rules = { contestType: 'TIERED', picksPerTier: 1, countedScores: 3, maxEntriesPerSquad: null };

    expect(ContestRulesRequestSchema.safeParse({
      ...rules,
      scoring: { scoringDefinition: 'FINISH_POSITION_POINTS', settings: { places: [{ place: 1, points: 5 }, { place: 2, points: 3 }, { place: 3, points: 1 }], didNotFinishPoints: 0 } },
    }).success).toBe(true);
    expect(ContestRulesRequestSchema.safeParse({
      ...rules,
      scoring: { scoringDefinition: 'FINISH_POSITION_POINTS', settings: {} },
    }).success).toBe(false);
  });
});

// #2018: every sport's tiebreaker is read the same way, from its kind and range in the model.
describe('contest tiebreaker', () => {
  const golf = { kind: TiebreakerKind.WINNING_SCORE_TO_PAR, min: -30, max: 10 };
  const game = { kind: TiebreakerKind.GAME_TOTAL_POINTS, min: 0, max: 999 };

  it('takes a guess at either end of the range and refuses one past it, whatever the kind', () => {
    expect([-30, 10, -31, 11].map((guess) => tiebreakerGuessIssue(golf, guess))).toEqual([null, null, 'OUT_OF_RANGE', 'OUT_OF_RANGE']);
    expect([0, 999, -1, 1000].map((guess) => tiebreakerGuessIssue(game, guess))).toEqual([null, null, 'OUT_OF_RANGE', 'OUT_OF_RANGE']);
  });

  it('refuses any guess where the contest has no tiebreaker, and always takes clearing the guess', () => {
    expect(tiebreakerGuessIssue(null, 0)).toBe('NOT_TAKEN');
    expect(tiebreakerGuessIssue(null, null)).toBeNull();
    expect(tiebreakerGuessIssue(golf, null)).toBeNull();
  });

  it('measures the guess against the fact its kind names, and against nothing without a tiebreaker', () => {
    const facts = { winningScoreToPar: -14, tiebreakerGameTotalPoints: 47 };
    expect(tiebreakerActual(golf, facts)).toBe(-14);
    expect(tiebreakerActual(game, facts)).toBe(47);
    expect(tiebreakerActual(null, facts)).toBeNull();
  });

  it('reads the winning score as the first-place standing\'s score to par, and none while nobody is first', () => {
    expect(winningScoreToPar([{ position: 2, scoreToPar: -9 }, null, { position: 1, scoreToPar: -12 }])).toBe(-12);
    expect(winningScoreToPar([{ position: null, scoreToPar: -3 }])).toBeNull();
  });

  it('puts a guess its distance from the actual value, a missing guess after every guess, and every guess level before the actual is known', () => {
    expect(tiebreakerDistance(-10, -14)).toBe(4);
    expect(tiebreakerDistance(null, -14)).toBe(Number.POSITIVE_INFINITY);
    expect(tiebreakerDistance(-10, null)).toBe(0);
    expect(tiebreakerDistance(null, null)).toBe(0);
  });

  it('writes a winning-score guess as a golf total and a points guess as its number', () => {
    expect([0, 3, -12].map((guess) => formatTiebreakerGuess(TiebreakerKind.WINNING_SCORE_TO_PAR, guess))).toEqual(['E', '+3', '-12']);
    expect(formatTiebreakerGuess(TiebreakerKind.GAME_TOTAL_POINTS, 47)).toBe('47');
  });

  it('shares a place only between entries level on both score and tie order, and places an unscored entry nowhere', () => {
    expect(rankSortedStandings([
      { score: 10, tieOrder: 1 },
      { score: 10, tieOrder: 3 },
      { score: 10, tieOrder: 3 },
      { score: 8, tieOrder: 0 },
      { score: null, tieOrder: 0 },
    ])).toEqual([
      { position: 1, displayPosition: '1' },
      { position: 2, displayPosition: 'T2' },
      { position: 2, displayPosition: 'T2' },
      { position: 4, displayPosition: '4' },
      { position: null, displayPosition: null },
    ]);
  });
});

describe('which contests read a tiebreaker kind', () => {
  it('reads the winning score to par only in a stroke-play roster contest', () => {
    expect(tiebreakerKindIsRead(TiebreakerKind.WINNING_SCORE_TO_PAR, typeDefinitionOf(ContestType.TIERED), scoringFamilyDefinitions.definitionOf(ScoringFamily.STROKE_PLAY))).toBe(true);
    expect(tiebreakerKindIsRead(TiebreakerKind.WINNING_SCORE_TO_PAR, typeDefinitionOf(ContestType.BUDGET_PICK), scoringFamilyDefinitions.definitionOf(ScoringFamily.STROKE_PLAY))).toBe(true);
    expect(tiebreakerKindIsRead(TiebreakerKind.WINNING_SCORE_TO_PAR, typeDefinitionOf(ContestType.PICK_EM), scoringFamilyDefinitions.definitionOf(ScoringFamily.STROKE_PLAY))).toBe(false);
    expect(tiebreakerKindIsRead(TiebreakerKind.WINNING_SCORE_TO_PAR, typeDefinitionOf(ContestType.TIERED), scoringFamilyDefinitions.definitionOf(ScoringFamily.HEAD_TO_HEAD))).toBe(false);
  });

  it('reads the game total points only in a pick\'em or bracket contest, and only on a family whose games have them', () => {
    expect(tiebreakerKindIsRead(TiebreakerKind.GAME_TOTAL_POINTS, typeDefinitionOf(ContestType.PICK_EM), scoringFamilyDefinitions.definitionOf(ScoringFamily.HEAD_TO_HEAD))).toBe(true);
    expect(tiebreakerKindIsRead(TiebreakerKind.GAME_TOTAL_POINTS, typeDefinitionOf(ContestType.BRACKET), scoringFamilyDefinitions.definitionOf(ScoringFamily.HEAD_TO_HEAD))).toBe(true);
    expect(tiebreakerKindIsRead(TiebreakerKind.GAME_TOTAL_POINTS, typeDefinitionOf(ContestType.PICK_EM), scoringFamilyDefinitions.definitionOf(ScoringFamily.FINISH_POSITION))).toBe(false);
    expect(tiebreakerKindIsRead(TiebreakerKind.GAME_TOTAL_POINTS, typeDefinitionOf(ContestType.SURVIVOR), scoringFamilyDefinitions.definitionOf(ScoringFamily.HEAD_TO_HEAD))).toBe(false);
    expect(tiebreakerKindIsRead(TiebreakerKind.GAME_TOTAL_POINTS, typeDefinitionOf(ContestType.TIERED), scoringFamilyDefinitions.definitionOf(ScoringFamily.STROKE_PLAY))).toBe(false);
  });
});
