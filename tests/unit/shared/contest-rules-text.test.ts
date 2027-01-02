import { enumLabel } from '@poolmaster/shared/display-strings';
import {
  describeSurvivorRules,
  GamePickBasis,
  PeriodUnit,
  PickEmMode,
  ScoringDefinition,
  ContestType,
  describeKnockoutRoundPoints,
  formatContestRules,
  formatEntriesPerTeam,
  formatEntriesPerTeamSentence,
  formatPickEmRulesName,
  formatContestTypeName,
  formatSpread,
  type ContestGamesWords,
  type ContestRulesWords,
  type SportNoun,
} from '@poolmaster/shared/domain';

// Contest rules in words (#845): the one place web and email take their sentences from, so each
// contest type's sentence and suggested name is pinned here, edge by edge.

const golfer: SportNoun = { one: 'golfer', many: 'golfers' };
/** A roster contest's scoring, which its sentence says nothing of. */
const FINISH_SCORING = { scoringDefinition: ScoringDefinition.FINISH_POSITION_POINTS } as const;
/** What the contest's games are like, as the API answers it: four quarters, with no game ending level. */
const GAMES: ContestGamesWords = { canEndTied: false, periods: { unit: PeriodUnit.QUARTER, count: 4 } };
const rules = (value: ContestRulesWords): ContestRulesWords => value;
const tiered = (picksPerTier: number, countedScores: number) =>
  rules({ contestType: ContestType.TIERED, picksPerTier, countedScores, scoring: FINISH_SCORING });

describe('formatContestRules — tiered', () => {
  it('reads an event with no tiers yet by its tiers', () => {
    expect(formatContestRules(tiered(1, 4), { tierCount: 0, rosterSize: null }, golfer, null, GAMES)).toBe('Pick 1 golfer from each of the event\'s tiers. The best 4 scores count.');
  });

  it('names every tier of the event, and the one tier of a one-tier event', () => {
    expect(formatContestRules(tiered(3, 2), { tierCount: 1, rosterSize: 3 }, golfer, null, GAMES)).toBe('Pick 3 golfers from the event\'s one tier. The best 2 scores count.');
    expect(formatContestRules(tiered(1, 4), { tierCount: 6, rosterSize: 6 }, golfer, null, GAMES)).toBe('Pick 1 golfer from each of 6 tiers. The best 4 scores count.');
  });
});

describe('formatContestRules — the other contest types', () => {
  it('names the salary cap of a budget contest when the event has one, and the salary cap alone when not', () => {
    const budget = rules({ contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4, scoring: FINISH_SCORING });

    expect(formatContestRules(budget, { tierCount: 0, rosterSize: null }, golfer, 50_000, GAMES)).toBe('Pick 6 golfers whose prices fit under the $50,000 salary cap. The best 4 scores count.');
    expect(formatContestRules(budget, { tierCount: 0, rosterSize: null }, golfer, null, GAMES)).toBe('Pick 6 golfers whose prices fit under the salary cap. The best 4 scores count.');
  });

  it('deals a sweepstakes entry its participants at random', () => {
    const draw = rules({ contestType: ContestType.RANDOM_DRAW, picksPerEntry: 3, countedScores: 3, scoring: FINISH_SCORING });
    expect(formatContestRules(draw, { tierCount: 0, rosterSize: null }, golfer, null, GAMES)).toBe('The draw deals each entry 3 golfers at random. Every score counts.');
  });

  const pickEm = (mode: PickEmMode, pickBasis: GamePickBasis, pointsPerWin = 1) => formatContestRules(rules({ contestType: ContestType.PICK_EM, mode, rankedTopN: null, scoring: { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin, pickBasis } } }), { tierCount: 0, rosterSize: null }, golfer, null, GAMES);

  it('reads pick\'em against the spread straight up and by confidence from its scoring\'s pick basis, and a confidence pool without the spread', () => {
    expect(pickEm(PickEmMode.STRAIGHT_UP, GamePickBasis.AGAINST_THE_SPREAD)).toBe('Pick the team that covers the spread in every game. A game that lands exactly on the spread scores nothing. A correct pick scores 1 point.');
    expect(pickEm(PickEmMode.CONFIDENCE, GamePickBasis.AGAINST_THE_SPREAD)).toBe('Pick the team that covers the spread in every game, then rank each week’s picks by confidence. A game that lands exactly on the spread scores nothing. A correct pick scores its confidence rank in points.');
    expect(pickEm(PickEmMode.CONFIDENCE, GamePickBasis.STRAIGHT_UP)).toBe('Pick the winner of every game, then rank each week’s picks by confidence. A correct pick scores its confidence rank in points.');
  });

  it('reads a pick\'em\'s stored points for a correct pick, times the confidence rank in a confidence pool', () => {
    expect(pickEm(PickEmMode.STRAIGHT_UP, GamePickBasis.STRAIGHT_UP, 3)).toBe('Pick the winner of every game. A correct pick scores 3 points.');
    expect(pickEm(PickEmMode.CONFIDENCE, GamePickBasis.STRAIGHT_UP, 2)).toBe('Pick the winner of every game, then rank each week’s picks by confidence. A correct pick scores 2 points times its confidence rank.');
  });

  it('cannot word a pick\'em without its correct-pick settings: its words carry its scoring, so the pairing does not compile (#3379)', () => {
    // @ts-expect-error a pick'em's words carry its correct-pick scoring
    const noScoring: ContestRulesWords = { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null };
    expect(noScoring.contestType).toBe(ContestType.PICK_EM);
  });

  it('reads a ranked pick\'em as counting only the week\'s games with a team in its poll\'s top N, set when the poll comes out', () => {
    expect(formatContestRules(rules({ contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: 25, scoring: { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin: 1, pickBasis: GamePickBasis.STRAIGHT_UP } } }), { tierCount: 0, rosterSize: null }, golfer, null, GAMES))
      .toBe('Pick the winner of every game. A correct pick scores 1 point. Each week counts only the games with a team ranked in the top 25 of that week’s poll. The week’s games are set when its poll comes out.');
  });

  it('reads a bracket as the whole bracket filled in before play starts', () => {
    expect(formatContestRules(rules({ contestType: ContestType.BRACKET }), { tierCount: 0, rosterSize: null }, golfer, null, GAMES)).toBe('Fill in the whole bracket before play starts: pick every winner, all the way to the final.');
  });

  it('reads a survivor\'s team reuse and lives as the contest\'s rules say, deciding neither itself, and a squares limit in boxes', () => {
    const survivor = (reuseTeamsOnceAllUsed: boolean, lives = 1) => formatContestRules(rules({ contestType: ContestType.SURVIVOR, lives, reuseTeamsOnceAllUsed }), { tierCount: 0, rosterSize: null }, golfer, null, GAMES);

    expect(survivor(true)).toContain('never the same team twice until every team has been picked');
    expect(survivor(false)).toContain('Pick one team to win each week, and never the same team twice. A loss');
    expect(survivor(true)).not.toContain('lose once');
    expect(survivor(true, 2)).toContain('You can lose once and stay in; a second loss puts you out.');
    expect(describeSurvivorRules({ lives: 2, reuseTeamsOnceAllUsed: false })).toBe(survivor(false, 2));
    expect(formatContestRules(rules({ contestType: ContestType.SQUARES, maxSquaresPerEntry: 1 }), { tierCount: 0, rosterSize: null }, golfer, null, GAMES)).toMatch(/^Claim up to 1 box on a 10x10 grid/);
  });

  const squares = (periods: ContestGamesWords['periods']) => formatContestRules(rules({ contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 }), { tierCount: 0, rosterSize: null }, golfer, null, { canEndTied: false, periods });

  it.each([
    [PeriodUnit.QUARTER, 4, 'at the end of each quarter before the last'],
    [PeriodUnit.HALF, 2, 'at half-time'],
    [PeriodUnit.PERIOD, 3, 'at the end of each period before the last'],
    [PeriodUnit.INNING, 9, 'at the end of each inning before the last'],
    [PeriodUnit.HOLE, 18, 'at the end of each hole before the last'],
  ])('says when a box wins in a game played in %s periods, names no other period, and says overtime counts in the final score', (unit, count, moments) => {
    const sentence = squares({ unit, count });

    expect(sentence).toBe(`Claim up to 10 boxes on a 10x10 grid. The numbers are drawn when the grid fills or 5 minutes before the game starts. The box matching the last digit of each team's score wins ${moments}, and again at the final score, which counts overtime.`);
    const others = ['quarter', 'half', 'period', 'inning', 'hole'].filter((word) => !moments.includes(word));
    expect(others.filter((word) => sentence.includes(word))).toEqual([]);
  });

  it('says a straight-up pick\'em whose games can end level scores such a game for nobody, and says nothing of it where none can or the spread decides', () => {
    const sentence = (pickBasis: GamePickBasis, canEndTied: boolean) => formatContestRules(
      rules({ contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null, scoring: { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin: 1, pickBasis } } }),
      { tierCount: 0, rosterSize: null },
      golfer,
      null,
      { canEndTied, periods: null },
    );

    expect(sentence(GamePickBasis.STRAIGHT_UP, true)).toBe('Pick the winner of every game. A correct pick scores 1 point. A game that ends level scores for nobody.');
    expect(sentence(GamePickBasis.STRAIGHT_UP, false)).not.toContain('level');
    expect(sentence(GamePickBasis.AGAINST_THE_SPREAD, true)).not.toContain('level');
  });

  it('says what a round not played adds in every roster contest scored by strokes to par, from its own setting, and nothing in any other scoring', () => {
    const strokes = (unplayedRoundToPar: number) => ({ scoringDefinition: ScoringDefinition.STROKES_TO_PAR_TOTAL, settings: { unplayedRoundToPar } }) as const;
    const sentence = (value: ContestRulesWords) => formatContestRules(value, { tierCount: 6, rosterSize: 6 }, golfer, null, GAMES);
    const EIGHT_OVER = 'Each round a golfer does not play, after a missed cut or a withdrawal, counts as 8 over par.';

    expect(sentence({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4, scoring: strokes(8) })).toContain(EIGHT_OVER);
    expect(sentence({ contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4, scoring: strokes(8) })).toContain(EIGHT_OVER);
    expect(sentence({ contestType: ContestType.RANDOM_DRAW, picksPerEntry: 3, countedScores: 3, scoring: strokes(8) })).toContain(EIGHT_OVER);
    expect(sentence({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4, scoring: strokes(0) })).toContain('counts as even par.');
    expect(sentence(tiered(1, 4))).not.toContain('par');
  });
});

describe('contest rules labels', () => {
  it('formats the type, pick\'em rules, bracket start, entry limits and spreads as their choices read', () => {
    expect(formatContestTypeName(ContestType.RANDOM_DRAW)).toBe(enumLabel('ContestType', ContestType.RANDOM_DRAW));
    expect(formatPickEmRulesName({ mode: PickEmMode.CONFIDENCE, againstTheSpread: true, rankedTopN: null })).toBe('Confidence, against the spread');
    expect(formatPickEmRulesName({ mode: PickEmMode.STRAIGHT_UP, againstTheSpread: false, rankedTopN: null })).toBe('Straight up');
    expect(formatPickEmRulesName({ mode: PickEmMode.STRAIGHT_UP, againstTheSpread: false, rankedTopN: 25 })).toBe('Straight up, Top 25 games');
    expect([formatEntriesPerTeam(null), formatEntriesPerTeam(3)]).toEqual(['No limit', '3']);
    expect([formatEntriesPerTeamSentence(undefined), formatEntriesPerTeamSentence(1), formatEntriesPerTeamSentence(3)])
      .toEqual(['No limit on entries per member', '1 entry per member', '3 entries per member']);
    expect([formatSpread(0), formatSpread(7), formatSpread(-3.5)]).toEqual(['PK', '+7', '-3.5']);
  });
});

describe('describeKnockoutRoundPoints', () => {
  it('reads the first round\'s points and how they grow: the same, doubled or multiplied each round after', () => {
    expect(describeKnockoutRoundPoints({ pointsPerWin: 1, roundMultiplier: 1, upsetBonusPerSeed: 0 }, false))
      .toBe('A win scores 1 point in the first round, the same in every round.');
    expect(describeKnockoutRoundPoints({ pointsPerWin: 2, roundMultiplier: 2, upsetBonusPerSeed: 0 }, false))
      .toBe('A win scores 2 points in the first round, doubled each round after.');
    expect(describeKnockoutRoundPoints({ pointsPerWin: 10, roundMultiplier: 3, upsetBonusPerSeed: 0 }, false))
      .toBe('A win scores 10 points in the first round, multiplied by 3 each round after.');
  });

  it('reads what a win before the knockout rounds scores first, and then words the round values as knockout wins', () => {
    expect(describeKnockoutRoundPoints({ pointsPerWin: 2, roundMultiplier: 2, upsetBonusPerSeed: 0, nonKnockoutPointsPerWin: 1 }, false))
      .toBe('A win before the knockout rounds scores 1 point. A knockout win scores 2 points in the first knockout round, doubled each round after.');
    expect(describeKnockoutRoundPoints({ pointsPerWin: 1, roundMultiplier: 1, upsetBonusPerSeed: 0, nonKnockoutPointsPerWin: 1 }, false))
      .toBe('A win before the knockout rounds scores 1 point. A knockout win scores 1 point in every round.');
    expect(describeKnockoutRoundPoints({ pointsPerWin: 4, roundMultiplier: 3, upsetBonusPerSeed: 0, nonKnockoutPointsPerWin: 2 }, false))
      .toBe('A win before the knockout rounds scores 2 points. A knockout win scores 4 points in the first knockout round, multiplied by 3 each round after.');
  });

  it('words a contest whose wins before the knockout rounds score nothing as before, whether the setting is null or left out', () => {
    expect(describeKnockoutRoundPoints({ pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0, nonKnockoutPointsPerWin: null }, false))
      .toBe('A win scores 1 point in the first round, doubled each round after.');
  });

  it('tells members a bye counts as a win where the API says so, and reads the upset bonus as the seed difference, times the bonus when it is more than 1', () => {
    expect(describeKnockoutRoundPoints({ pointsPerWin: 1, roundMultiplier: 1, upsetBonusPerSeed: 1 }, true))
      .toBe('A win scores 1 point in the first round, the same in every round. A bye counts as a win. A win over a better seed adds the seed difference.');
    expect(describeKnockoutRoundPoints({ pointsPerWin: 1, roundMultiplier: 1, upsetBonusPerSeed: 3 }, false))
      .toBe('A win scores 1 point in the first round, the same in every round. A win over a better seed adds the seed difference times 3.');
  });
});

describe('formatContestRules — Clutch Card', () => {
  it('words a Clutch Card\'s picks as players by tier, whatever the sport calls its competitors (#2030)', () => {
    const clutch = { contestType: ContestType.CLUTCH_CARD, picksPerTier: 1, countedScores: 4, scoring: FINISH_SCORING } as const;

    expect(formatContestRules(clutch, { tierCount: 6, rosterSize: null }, { one: 'team', many: 'teams' }, null, GAMES)).toBe('Pick 1 player from each of 6 tiers. The best 4 scores count.');
  });
});

describe('contest rules in the reader\'s language', () => {
  it('reads every sentence from the display strings, so a reader whose language has no words of its own reads the same English', () => {
    const survivor = rules({ contestType: ContestType.SURVIVOR, reuseTeamsOnceAllUsed: false, lives: 2 });
    expect(formatContestRules(tiered(1, 4), { tierCount: 6, rosterSize: 6 }, golfer, null, GAMES, 'fr-FR')).toBe(formatContestRules(tiered(1, 4), { tierCount: 6, rosterSize: 6 }, golfer, null, GAMES));
    expect(formatContestRules(survivor, { tierCount: 0, rosterSize: null }, golfer, null, GAMES, 'fr-FR'))
      .toBe('Pick one team to win each week, and never the same team twice. A loss, a tie or a week not submitted before entries close costs a life. You can lose once and stay in; a second loss puts you out. The contest ends after its last week, or sooner if one entry or none is left. The last entries standing win.');
    expect(formatEntriesPerTeamSentence(3, 'en-GB')).toBe('3 entries per member');
    expect(formatEntriesPerTeamSentence(null, 'en-GB')).toBe('No limit on entries per member');
  });
});
