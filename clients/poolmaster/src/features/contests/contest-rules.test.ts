import { describeSurvivorRules, formatContestRules, formatEntriesPerTeam, formatEntriesPerTeamSentence, formatContestTypeName, GamePickBasis, PeriodUnit, PickEmMode, ScoringDefinition, ContestType, Sport, sportVocabulary } from '@poolmaster/contract';
import { describe, expect, it } from 'vitest';
import { RULES_LIMITS, tieredChoices } from '@/test/rules-bounds';
import { parseContestRules } from './contest-rules-form';
import { EMPTY_CONTEST_RULES, type ContestRulesBounds } from './contest-rules/rules-module';
import { SETUP_RULES_VALUES } from './test/contest-rules-values';

/** The API's bounds for an event with no tiers yet, and for six tiers of five. */
const NO_TIERS: ContestRulesBounds = { limits: RULES_LIMITS, fixedEntryLimit: null, tieredRosterChoices: [] };
const SIX_TIERS: ContestRulesBounds = { limits: RULES_LIMITS, fixedEntryLimit: null, tieredRosterChoices: tieredChoices(6, 5) };

const GOLFER = sportVocabulary(Sport.GOLF).participant;
const HORSE = sportVocabulary(Sport.HORSE_RACING).participant;
/** A straight-up pick'em's scoring, a point a correct pick. */
const STRAIGHT_UP_SCORING = { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin: 1, pickBasis: GamePickBasis.STRAIGHT_UP } } as const;

/** A roster contest's scoring, which its sentence says nothing of. */
const FINISH_SCORING = { scoringDefinition: ScoringDefinition.FINISH_POSITION_POINTS } as const;
/** What the contest's games are like, as the API answers it: four quarters, with no game ending level. */
const GAMES = { canEndTied: false, periods: { unit: PeriodUnit.QUARTER, count: 4 } } as const;

describe('contest rules sentence', () => {
  it('names the picks in the event sport\'s words, so a horse racing contest reads horses, not golfers', () => {
    expect(formatContestRules({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 3, scoring: FINISH_SCORING }, { tierCount: 3, rosterSize: 3 }, HORSE, null, GAMES))
      .toBe('Pick 1 horse from each of 3 tiers. Every score counts.');
    expect(formatContestRules({ contestType: ContestType.RANDOM_DRAW, picksPerEntry: 2, countedScores: 1, scoring: FINISH_SCORING }, { tierCount: 3, rosterSize: null }, HORSE, null, GAMES))
      .toBe('The draw deals each entry 2 horses at random. The best score counts.');
    expect(parseContestRules({ ...SETUP_RULES_VALUES, rosterSize: '13' }, ContestType.BUDGET_PICK, NO_TIERS, HORSE).error)
      .toMatch(/^Horses per entry must be between 3 and/);
  });

  it('names every contest type in plain words, so a new type without a name fails', () => {
    for (const contestType of Object.values(ContestType)) {
      expect(formatContestTypeName(contestType)).not.toMatch(/_|^[A-Z]+$/);
    }
    expect(formatContestTypeName(ContestType.TIERED)).toBe('Tiered');
  });

  it('reads a tiered contest as picks per tier across the event\'s tiers and the best scores that count', () => {
    expect(formatContestRules({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4, scoring: FINISH_SCORING }, { tierCount: 6, rosterSize: 6 }, GOLFER, null, GAMES))
      .toBe('Pick 1 golfer from each of 6 tiers. The best 4 scores count.');
    expect(formatContestRules({ contestType: ContestType.TIERED, picksPerTier: 2, countedScores: 1, scoring: FINISH_SCORING }, { tierCount: 6, rosterSize: 12 }, GOLFER, null, GAMES))
      .toBe('Pick 2 golfers from each of 6 tiers. The best score counts.');
  });

  it('says every score counts when the counted scores cover the whole roster', () => {
    expect(formatContestRules({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 6, scoring: FINISH_SCORING }, { tierCount: 6, rosterSize: 6 }, GOLFER, null, GAMES))
      .toBe('Pick 1 golfer from each of 6 tiers. Every score counts.');
  });

  it('still reads sensibly before the event has tiers', () => {
    expect(formatContestRules({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4, scoring: FINISH_SCORING }, { tierCount: 0, rosterSize: null }, GOLFER, null, GAMES))
      .toBe("Pick 1 golfer from each of the event's tiers. The best 4 scores count.");
  });

  it('reads a budget contest as a roster under the salary cap and the best scores that count', () => {
    expect(formatContestRules({ contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4, scoring: FINISH_SCORING }, { tierCount: 6, rosterSize: null }, GOLFER, null, GAMES))
      .toBe('Pick 6 golfers whose prices fit under the salary cap. The best 4 scores count.');
    expect(formatContestRules({ contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 6, scoring: FINISH_SCORING }, { tierCount: 0, rosterSize: null }, GOLFER, null, GAMES))
      .toBe('Pick 6 golfers whose prices fit under the salary cap. Every score counts.');
  });

  it('names the event\'s salary cap in a budget sentence once it is known', () => {
    expect(formatContestRules({ contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4, scoring: FINISH_SCORING }, { tierCount: 0, rosterSize: null }, GOLFER, 50_000, GAMES))
      .toBe('Pick 6 golfers whose prices fit under the $50,000 salary cap. The best 4 scores count.');
  });

  it('shows an unlimited entry allowance as No limit', () => {
    expect(formatEntriesPerTeam(null)).toBe('No limit');
    expect(formatEntriesPerTeam(undefined)).toBe('No limit');
    expect(formatEntriesPerTeam(3)).toBe('3');
  });
});

describe('contest rules form', () => {
  const valid = { ...SETUP_RULES_VALUES, picksPerTier: '1', countedScores: '4', maxEntriesPerTeam: '2' };

  it('sends the entry limit as null (no limit) when No limit is ticked, so a saved limit is cleared', () => {
    expect(parseContestRules({ ...valid, unlimitedEntries: true, maxEntriesPerTeam: '' }, ContestType.TIERED, SIX_TIERS, GOLFER).configuration)
      .toEqual({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4, maxEntriesPerSquad: null });
  });

  it('refuses an entry limit that is not a positive whole number', () => {
    expect(parseContestRules({ ...valid, maxEntriesPerTeam: '1.5' }, ContestType.TIERED, SIX_TIERS, GOLFER).error).toBe('Entries per member must be a whole number of at least 1.');
  });

  it('starts every count field blank, holding no rule value of its own, until a setup\'s rules from the API fill it', () => {
    const { countedScores, maxEntriesPerTeam, picksPerEntry, picksPerTier, rosterSize, maxSquaresPerEntry, pickEmRankedTopN, survivorLives } = EMPTY_CONTEST_RULES;
    expect([countedScores, maxEntriesPerTeam, picksPerEntry, picksPerTier, rosterSize, maxSquaresPerEntry, pickEmRankedTopN]).toEqual(['', '', '', '', '', '', '']);
    expect(survivorLives).toBeNull();
  });
});

describe('pick\'em rules in words', () => {
  const TEAM = sportVocabulary(Sport.FOOTBALL).participant;

  it('names pick\'em in product words', () => {
    expect(formatContestTypeName(ContestType.PICK_EM)).toBe('Pick’em');
  });

  it('reads a straight-up contest as picking every game\'s winner, and a confidence one as also ranking each week\'s picks', () => {
    expect(formatContestRules({ contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null, scoring: STRAIGHT_UP_SCORING }, { tierCount: 0, rosterSize: null }, TEAM, null, GAMES))
      .toBe('Pick the winner of every game. A correct pick scores 1 point.');
    expect(formatContestRules({ contestType: ContestType.PICK_EM, mode: PickEmMode.CONFIDENCE, rankedTopN: null, scoring: STRAIGHT_UP_SCORING }, { tierCount: 0, rosterSize: null }, TEAM, null, GAMES))
      .toBe('Pick the winner of every game, then rank each week’s picks by confidence. A correct pick scores its confidence rank in points.');
  });

  it('reads a pool scored against the spread as picking the team that covers, with a game on the spread scoring nothing', () => {
    const againstTheSpread = { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin: 1, pickBasis: GamePickBasis.AGAINST_THE_SPREAD } } as const;
    expect(formatContestRules({ contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null, scoring: againstTheSpread }, { tierCount: 0, rosterSize: null }, TEAM, null, GAMES))
      .toBe('Pick the team that covers the spread in every game. A game that lands exactly on the spread scores nothing. A correct pick scores 1 point.');
    expect(formatContestRules({ contestType: ContestType.PICK_EM, mode: PickEmMode.CONFIDENCE, rankedTopN: null, scoring: againstTheSpread }, { tierCount: 0, rosterSize: null }, TEAM, null, GAMES))
      .toBe('Pick the team that covers the spread in every game, then rank each week’s picks by confidence. A game that lands exactly on the spread scores nothing. A correct pick scores its confidence rank in points.');
  });
});

describe('survivor rules in words', () => {
  const TEAM = sportVocabulary(Sport.FOOTBALL).participant;
  const ONE_LIFE = { contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: true } as const;

  it('names survivor and reads its rules as one winner a week, each team once (until all are picked where the contest allows it), out after a loss', () => {
    expect(formatContestTypeName(ContestType.SURVIVOR)).toBe('Survivor');
    expect(formatContestRules(ONE_LIFE, { tierCount: 0, rosterSize: null }, TEAM, null, GAMES)).toBe(
      'Pick one team to win each week, and never the same team twice until every team has been picked. A loss, a tie or a week not submitted before entries close puts the entry out. The contest ends after its last week, or sooner if one entry or none is left. The last entries standing win.',
    );
    expect(formatContestRules({ ...ONE_LIFE, reuseTeamsOnceAllUsed: false }, { tierCount: 0, rosterSize: null }, TEAM, null, GAMES)).toBe(
      'Pick one team to win each week, and never the same team twice. A loss, a tie or a week not submitted before entries close puts the entry out. The contest ends after its last week, or sooner if one entry or none is left. The last entries standing win.',
    );
    expect(describeSurvivorRules(ONE_LIFE)).toBe(formatContestRules(ONE_LIFE, { tierCount: 0, rosterSize: null }, TEAM, null, GAMES));
  });

  it('mentions the second life only in a two-life survivor contest, where a loss costs a life and a second puts the entry out', () => {
    expect(formatContestRules({ ...ONE_LIFE, lives: 2 }, { tierCount: 0, rosterSize: null }, TEAM, null, GAMES)).toBe(
      'Pick one team to win each week, and never the same team twice until every team has been picked. A loss, a tie or a week not submitted before entries close costs a life. You can lose once and stay in; a second loss puts you out. The contest ends after its last week, or sooner if one entry or none is left. The last entries standing win.',
    );
    expect(formatContestRules(ONE_LIFE, { tierCount: 0, rosterSize: null }, TEAM, null, GAMES)).not.toContain('lose once');
  });
});

describe('squares rules in words', () => {
  const TEAM = sportVocabulary(Sport.FOOTBALL).participant;

  it('names squares, and reads its rules as boxes on a grid won by last digits', () => {
    expect(formatContestTypeName(ContestType.SQUARES)).toBe('Squares');
    expect(formatContestRules({ contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 }, { tierCount: 0, rosterSize: null }, TEAM, null, GAMES)).toBe(
      'Claim up to 10 boxes on a 10x10 grid. The numbers are drawn when the grid fills or 5 minutes before the game starts. The box matching the last digit of each team\'s score wins at the end of each quarter before the last, and again at the final score, which counts overtime.',
    );
  });
});

describe('bracket rules in words', () => {
  const TEAM = sportVocabulary(Sport.BASKETBALL).participant;

  it('names a full bracket contest Bracket and reads its rules as every winner picked to the final before play starts', () => {
    expect(formatContestTypeName(ContestType.BRACKET)).toBe('Bracket');
    expect(formatContestRules({ contestType: ContestType.BRACKET }, { tierCount: 4, rosterSize: null }, TEAM, null, GAMES))
      .toBe('Fill in the whole bracket before play starts: pick every winner, all the way to the final.');
  });
});

describe('Create contest wording', () => {
  it('says entries per member as a phrase a member reads', () => {
    expect(formatEntriesPerTeamSentence(1)).toBe('1 entry per member');
    expect(formatEntriesPerTeamSentence(3)).toBe('3 entries per member');
    expect(formatEntriesPerTeamSentence(null)).toBe('No limit on entries per member');
  });
});
