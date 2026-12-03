import { enumLabel } from '@poolmaster/shared/display-strings';
import {
  GamePickBasis,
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
  suggestContestName,
  type ContestRules,
  type SportNoun,
} from '@poolmaster/shared/domain';

// Contest rules in words (#845): the one place web and email take their sentences from, so each
// contest type's sentence and suggested name is pinned here, edge by edge.

const golfer: SportNoun = { one: 'golfer', many: 'golfers' };
const rules = (value: Record<string, unknown>) => value as unknown as ContestRules;
const tiered = (picksPerTier: number, countedScores: number) =>
  rules({ contestType: ContestType.TIERED, picksPerTier, countedScores });

describe('formatContestRules — tiered', () => {
  it('reads an event with no tiers yet by its tiers', () => {
    expect(formatContestRules(tiered(1, 4), 0, golfer, null, null)).toBe('Pick 1 golfer from each of the event\'s tiers. The best 4 scores count.');
  });

  it('names every tier of the event, and the one tier of a one-tier event', () => {
    expect(formatContestRules(tiered(3, 2), 1, golfer, null, null)).toBe('Pick 3 golfers from the event\'s one tier. The best 2 scores count.');
    expect(formatContestRules(tiered(1, 4), 6, golfer, null, null)).toBe('Pick 1 golfer from each of 6 tiers. The best 4 scores count.');
  });
});

describe('formatContestRules — the other contest types', () => {
  it('names the salary cap of a budget contest when the event has one, and the salary cap alone when not', () => {
    const budget = rules({ contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4 });

    expect(formatContestRules(budget, 0, golfer, 50_000, null)).toBe('Pick 6 golfers whose prices fit under the $50,000 salary cap. The best 4 scores count.');
    expect(formatContestRules(budget, 0, golfer, null, null)).toBe('Pick 6 golfers whose prices fit under the salary cap. The best 4 scores count.');
  });

  it('deals a sweepstakes entry its participants at random', () => {
    const draw = rules({ contestType: ContestType.RANDOM_DRAW, picksPerEntry: 3, countedScores: 3 });
    expect(formatContestRules(draw, 0, golfer, null, null)).toBe('The draw deals each entry 3 golfers at random. Every score counts.');
  });

  it('reads pick\'em against the spread straight up and by confidence from its scoring\'s pick basis, and a confidence pool without the spread', () => {
    const pickEm = (mode: PickEmMode, pickBasis: GamePickBasis) => formatContestRules(
      rules({ contestType: ContestType.PICK_EM, mode }),
      0,
      golfer,
      null,
      { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin: 1, pickBasis } },
    );

    expect(pickEm(PickEmMode.STRAIGHT_UP, GamePickBasis.AGAINST_THE_SPREAD)).toBe('Pick the team that covers the spread in every game. A game that lands exactly on the spread scores nothing.');
    expect(pickEm(PickEmMode.CONFIDENCE, GamePickBasis.AGAINST_THE_SPREAD)).toBe('Pick the team that covers the spread in every game, then rank each week’s picks by confidence. A game that lands exactly on the spread scores nothing.');
    expect(pickEm(PickEmMode.CONFIDENCE, GamePickBasis.STRAIGHT_UP)).toBe('Pick the winner of every game, then rank each week’s picks by confidence.');
  });

  it('reads a pick\'em with no scoring yet as picking every game\'s winner', () => {
    expect(formatContestRules(rules({ contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP }), 0, golfer, null, null)).toBe('Pick the winner of every game.');
  });

  it('reads a bracket as the whole bracket filled in before the first game', () => {
    expect(formatContestRules(rules({ contestType: ContestType.BRACKET }), 0, golfer, null, null)).toBe('Fill in the whole bracket before the first game: pick the winner of every game, all the way to the final.');
  });

  it('reads survivor team reuse as on unless the contest turns it off, and a squares limit in boxes', () => {
    const survivor = (reuseTeamsOnceAllUsed: boolean | undefined) => formatContestRules(rules({ contestType: ContestType.SURVIVOR, reuseTeamsOnceAllUsed }), 0, golfer, null, null);

    expect(survivor(undefined)).toContain('never the same team twice until every team has been picked');
    expect(survivor(false)).toContain('Pick one team to win each week, and never the same team twice. A loss');
    expect(survivor(undefined)).not.toContain('lose once');
    expect(formatContestRules(rules({ contestType: ContestType.SURVIVOR, lives: 2 }), 0, golfer, null, null)).toContain('You can lose once and stay in; a second loss puts you out.');
    expect(formatContestRules(rules({ contestType: ContestType.SQUARES, maxSquaresPerEntry: 1 }), 0, golfer, null, null)).toMatch(/^Claim up to 1 box on a 10x10 grid/);
  });

  it('says a squares contest\'s numbers are drawn when the grid fills or 5 minutes before kickoff', () => {
    expect(formatContestRules(rules({ contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 }), 0, golfer, null, null))
      .toContain('The numbers are drawn when the grid fills or 5 minutes before kickoff');
  });
});

describe('suggestContestName', () => {
  it('suggests a name for each contest type from the event and the rules, falling back to the type when the rules are not its own', () => {
    const name = (contestType: ContestType, configuration: ContestRules | null, tierCount = 0) =>
      suggestContestName('The Masters', contestType, configuration, tierCount);

    expect(name(ContestType.TIERED, tiered(1, 4), 6)).toBe('The Masters Pick 6');
    expect(name(ContestType.TIERED, tiered(1, 4), 0)).toBe('The Masters Tiered');
    expect(name(ContestType.BUDGET_PICK, rules({ contestType: ContestType.BUDGET_PICK, rosterSize: 6 }))).toBe('The Masters Budget Pick 6');
    expect(name(ContestType.BUDGET_PICK, null)).toBe('The Masters Budget');
    expect(name(ContestType.RANDOM_DRAW, null)).toBe('The Masters Sweepstake');
    expect(name(ContestType.PICK_EM, null)).toBe('The Masters Pick’em');
    expect(name(ContestType.BRACKET, rules({ contestType: ContestType.BRACKET }))).toBe('The Masters Bracket');
    expect(name(ContestType.BRACKET, null)).toBe('The Masters Bracket');
    expect(name(ContestType.SURVIVOR, null)).toBe('The Masters Survivor');
    expect(name(ContestType.SQUARES, null)).toBe('The Masters Squares');
  });
});

describe('contest rules labels', () => {
  it('formats the type, pick\'em rules, bracket start, entry limits and spreads as their choices read', () => {
    expect(formatContestTypeName(ContestType.RANDOM_DRAW)).toBe(enumLabel('ContestType', ContestType.RANDOM_DRAW));
    expect(formatPickEmRulesName({ mode: PickEmMode.CONFIDENCE, againstTheSpread: true })).toBe('Confidence, against the spread');
    expect(formatPickEmRulesName({ mode: PickEmMode.STRAIGHT_UP, againstTheSpread: false })).toBe('Straight up');
    expect([formatEntriesPerTeam(null), formatEntriesPerTeam(3)]).toEqual(['No limit', '3']);
    expect([formatEntriesPerTeamSentence(undefined), formatEntriesPerTeamSentence(1), formatEntriesPerTeamSentence(3)])
      .toEqual(['No limit on entries per member', '1 entry per member', '3 entries per member']);
    expect([formatSpread(0), formatSpread(7), formatSpread(-3.5)]).toEqual(['PK', '+7', '-3.5']);
  });
});

describe('describeKnockoutRoundPoints', () => {
  it('reads the first round\'s points and how they grow: the same, doubled or multiplied each round after', () => {
    expect(describeKnockoutRoundPoints({ pointsPerWin: 1, roundMultiplier: 1, upsetBonusPerSeed: 0 }, ContestType.BRACKET))
      .toBe('A win scores 1 point in the first round, the same in every round.');
    expect(describeKnockoutRoundPoints({ pointsPerWin: 2, roundMultiplier: 2, upsetBonusPerSeed: 0 }, ContestType.BRACKET))
      .toBe('A win scores 2 points in the first round, doubled each round after.');
    expect(describeKnockoutRoundPoints({ pointsPerWin: 10, roundMultiplier: 3, upsetBonusPerSeed: 0 }, ContestType.BRACKET))
      .toBe('A win scores 10 points in the first round, multiplied by 3 each round after.');
  });

  it('tells a roster contest a bye counts as a win, and reads the upset bonus as the seed difference, times the bonus when it is more than 1', () => {
    expect(describeKnockoutRoundPoints({ pointsPerWin: 1, roundMultiplier: 1, upsetBonusPerSeed: 1 }, ContestType.RANDOM_DRAW))
      .toBe('A win scores 1 point in the first round, the same in every round. A bye counts as a win. A win over a better seed adds the seed difference.');
    expect(describeKnockoutRoundPoints({ pointsPerWin: 1, roundMultiplier: 1, upsetBonusPerSeed: 3 }, ContestType.BRACKET))
      .toBe('A win scores 1 point in the first round, the same in every round. A win over a better seed adds the seed difference times 3.');
  });
});
