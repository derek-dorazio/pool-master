import { describeSurvivorRules, formatContestRules, formatEntriesPerTeam, formatEntriesPerTeamSentence, formatContestTypeName, GamePickBasis, PickEmMode, ScoringDefinition, ContestType, Sport, sportVocabulary } from '@poolmaster/contract';
import { type ContestScoring } from '@poolmaster/shared/domain';
import { describe, expect, it } from 'vitest';
import { RULES_LIMITS, tieredChoices } from '@/test/rules-bounds';
import { EMPTY_CONTEST_RULES, parseContestRules, toContestRulesValues, type ContestRulesBounds } from './contest-rules-form';
import { SETUP_RULES_VALUES } from './test/contest-rules-values';

/** The API's bounds for an event with no tiers yet, and for six tiers of five. */
const NO_TIERS: ContestRulesBounds = { limits: RULES_LIMITS, fixedEntryLimit: null, tieredRosterChoices: [] };
const SIX_TIERS: ContestRulesBounds = { limits: RULES_LIMITS, fixedEntryLimit: null, tieredRosterChoices: tieredChoices([5, 5, 5, 5, 5, 5]) };

const GOLFER = sportVocabulary(Sport.GOLF).participant;
const HORSE = sportVocabulary(Sport.HORSE_RACING).participant;
/** The scoring of a contest whose rules sentence names no scoring setting: a survivor's or a bracket's correct picks. */
const NO_SETTINGS_SCORING: ContestScoring = { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: null };
/** A straight-up pick'em's scoring, a point a correct pick. */
const STRAIGHT_UP_SCORING: ContestScoring = { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin: 1, pickBasis: GamePickBasis.STRAIGHT_UP } };

describe('contest rules sentence', () => {
  it('names the picks in the event sport\'s words, so a horse racing contest reads horses, not golfers', () => {
    expect(formatContestRules({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 3 }, NO_SETTINGS_SCORING, { tierCount: 3, rosterSize: 3 }, HORSE, null))
      .toBe('Pick 1 horse from each of 3 tiers. Every score counts.');
    expect(formatContestRules({ contestType: ContestType.RANDOM_DRAW, picksPerEntry: 2, countedScores: 1 }, NO_SETTINGS_SCORING, { tierCount: 3, rosterSize: null }, HORSE, null))
      .toBe('The draw deals each entry 2 horses at random. The best score counts.');
    expect(parseContestRules({ ...SETUP_RULES_VALUES, rosterSize: '13' }, ContestType.BUDGET_PICK, NO_TIERS, HORSE).error)
      .toMatch(/^Horses per entry must be between 1 and/);
  });

  it('names every contest type in plain words, so a new type without a name fails', () => {
    for (const contestType of Object.values(ContestType)) {
      expect(formatContestTypeName(contestType)).not.toMatch(/_|^[A-Z]+$/);
    }
    expect(formatContestTypeName(ContestType.TIERED)).toBe('Tiered');
  });

  it('reads a tiered contest as picks per tier across the event\'s tiers and the best scores that count', () => {
    expect(formatContestRules({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 }, NO_SETTINGS_SCORING, { tierCount: 6, rosterSize: 6 }, GOLFER, null))
      .toBe('Pick 1 golfer from each of 6 tiers. The best 4 scores count.');
    expect(formatContestRules({ contestType: ContestType.TIERED, picksPerTier: 2, countedScores: 1 }, NO_SETTINGS_SCORING, { tierCount: 6, rosterSize: 12 }, GOLFER, null))
      .toBe('Pick 2 golfers from each of 6 tiers. The best score counts.');
  });

  it('says every score counts when the counted scores cover the whole roster', () => {
    expect(formatContestRules({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 6 }, NO_SETTINGS_SCORING, { tierCount: 6, rosterSize: 6 }, GOLFER, null))
      .toBe('Pick 1 golfer from each of 6 tiers. Every score counts.');
  });

  it('still reads sensibly before the event has tiers', () => {
    expect(formatContestRules({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 }, NO_SETTINGS_SCORING, { tierCount: 0, rosterSize: null }, GOLFER, null))
      .toBe("Pick 1 golfer from each of the event's tiers. The best 4 scores count.");
  });

  it('reads a budget contest as a roster under the salary cap and the best scores that count', () => {
    expect(formatContestRules({ contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4 }, NO_SETTINGS_SCORING, { tierCount: 6, rosterSize: null }, GOLFER, null))
      .toBe('Pick 6 golfers whose prices fit under the salary cap. The best 4 scores count.');
    expect(formatContestRules({ contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 6 }, NO_SETTINGS_SCORING, { tierCount: 0, rosterSize: null }, GOLFER, null))
      .toBe('Pick 6 golfers whose prices fit under the salary cap. Every score counts.');
  });

  it('names the event\'s salary cap in a budget sentence once it is known', () => {
    expect(formatContestRules({ contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4 }, NO_SETTINGS_SCORING, { tierCount: 0, rosterSize: null }, GOLFER, 50_000))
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

  it('turns valid fields into the configuration the API takes', () => {
    expect(parseContestRules(valid, ContestType.TIERED, SIX_TIERS, GOLFER)).toEqual({
      configuration: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4, maxEntriesPerSquad: 2 },
      error: null,
    });
  });

  it('sends the entry limit as null (no limit) when No limit is ticked, so a saved limit is cleared', () => {
    expect(parseContestRules({ ...valid, unlimitedEntries: true, maxEntriesPerTeam: '' }, ContestType.TIERED, SIX_TIERS, GOLFER).configuration)
      .toEqual({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4, maxEntriesPerSquad: null });
  });

  it('refuses more scores that count than golfers picked, naming the roster size', () => {
    expect(parseContestRules({ ...valid, countedScores: '7' }, ContestType.TIERED, SIX_TIERS, GOLFER).error)
      .toBe('Scores that count must be between 1 and the 6 golfers picked.');
  });

  it('refuses a picks-per-tier or entry limit that is not a positive whole number', () => {
    expect(parseContestRules({ ...valid, picksPerTier: '0' }, ContestType.TIERED, NO_TIERS, GOLFER).error).toBe('Picks per tier must be a whole number of at least 1.');
    expect(parseContestRules({ ...valid, maxEntriesPerTeam: '1.5' }, ContestType.TIERED, SIX_TIERS, GOLFER).error).toBe('Entries per member must be a whole number of at least 1.');
  });

  it('refuses more picks per tier than the API offers for the event\'s smallest tier, naming that size', () => {
    expect(parseContestRules({ ...valid, picksPerTier: '6' }, ContestType.TIERED, SIX_TIERS, GOLFER).error).toBe('Picks per tier must be between 1 and 5.');
    expect(parseContestRules({ ...valid, picksPerTier: '0' }, ContestType.TIERED, SIX_TIERS, GOLFER).error).toBe('Picks per tier must be between 1 and 5.');
  });

  it('leaves picks per tier and scores that count to the API while the event\'s tiers are not filled', () => {
    expect(parseContestRules({ ...valid, picksPerTier: '9', countedScores: '40' }, ContestType.TIERED, NO_TIERS, GOLFER).configuration)
      .toEqual({ contestType: ContestType.TIERED, picksPerTier: 9, countedScores: 40, maxEntriesPerSquad: 2 });
    expect(parseContestRules({ ...valid, countedScores: '0' }, ContestType.TIERED, NO_TIERS, GOLFER).error).toBe('Scores that count must be a whole number of at least 1.');
  });

  it('turns a Clutch Card\'s fields into its own configuration and names players, not the event\'s participants, in its errors', () => {
    expect(parseContestRules(valid, ContestType.CLUTCH_CARD, SIX_TIERS, GOLFER).configuration)
      .toEqual({ contestType: ContestType.CLUTCH_CARD, picksPerTier: 1, countedScores: 4, maxEntriesPerSquad: 2 });
    expect(parseContestRules({ ...valid, countedScores: '7' }, ContestType.CLUTCH_CARD, SIX_TIERS, GOLFER).error)
      .toBe('Scores that count must be between 1 and the 6 players picked.');
  });

  it("checks each count against its range in the rules request schema before a setup brings the API's limits", () => {
    const unbounded: ContestRulesBounds = { limits: null, fixedEntryLimit: null, tieredRosterChoices: [] };
    expect(parseContestRules({ ...valid, rosterSize: '12', countedScores: '4' }, ContestType.BUDGET_PICK, unbounded, GOLFER).error).toBeNull();
    expect(parseContestRules({ ...valid, rosterSize: '13', countedScores: '4' }, ContestType.BUDGET_PICK, unbounded, GOLFER).error).toBe('Golfers per entry must be between 1 and 12.');
    expect(parseContestRules({ ...valid, rosterSize: '0' }, ContestType.BUDGET_PICK, unbounded, GOLFER).error).toBe('Golfers per entry must be between 1 and 12.');
    expect(parseContestRules({ ...valid, picksPerEntry: '0' }, ContestType.RANDOM_DRAW, unbounded, GOLFER).error).toBe('Golfers per entry must be between 1 and 12.');
    expect(parseContestRules({ ...valid, maxSquaresPerEntry: '0' }, ContestType.SQUARES, unbounded, GOLFER).error).toBe('Boxes per entry must be between 1 and 100.');
  });

  it('turns budget fields into budget rules, leaving the salary cap to the event', () => {
    expect(parseContestRules({ ...valid, rosterSize: '6' }, ContestType.BUDGET_PICK, NO_TIERS, GOLFER)).toEqual({
      configuration: { contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4, maxEntriesPerSquad: 2 },
      error: null,
    });
  });

  it('refuses a budget roster outside 1 to 12 golfers, or more scores that count than it holds', () => {
    expect(parseContestRules({ ...valid, rosterSize: '13' }, ContestType.BUDGET_PICK, NO_TIERS, GOLFER).error)
      .toBe('Golfers per entry must be between 1 and 12.');
    expect(parseContestRules({ ...valid, rosterSize: '3' }, ContestType.BUDGET_PICK, NO_TIERS, GOLFER).error)
      .toBe('Scores that count must be between 1 and the 3 golfers picked.');
  });

  it('starts every count field blank, holding no rule value of its own, until a setup\'s rules from the API fill it', () => {
    const { countedScores, maxEntriesPerTeam, picksPerEntry, picksPerTier, rosterSize, maxSquaresPerEntry, pickEmRankedTopN, survivorLives } = EMPTY_CONTEST_RULES;
    expect([countedScores, maxEntriesPerTeam, picksPerEntry, picksPerTier, rosterSize, maxSquaresPerEntry, pickEmRankedTopN]).toEqual(['', '', '', '', '', '', '']);
    expect(survivorLives).toBeNull();
  });

  it('fills only the preset\'s own format fields, keeping what the other format holds, and the entry count field as it stands when the preset has no limit', () => {
    const current = { ...valid, picksPerTier: '2', rosterSize: '8' };
    expect(toContestRulesValues({ contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 5, maxEntriesPerSquad: null }, current))
      .toEqual({ ...current, rosterSize: '6', countedScores: '5', unlimitedEntries: true });
  });
});

describe('pick\'em rules', () => {
  const TEAM = sportVocabulary(Sport.FOOTBALL).participant;

  it('names pick\'em in product words', () => {
    expect(formatContestTypeName(ContestType.PICK_EM)).toBe('Pick’em');
  });

  it('reads a straight-up contest as picking every game\'s winner, and a confidence one as also ranking each week\'s picks', () => {
    expect(formatContestRules({ contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null }, STRAIGHT_UP_SCORING, { tierCount: 0, rosterSize: null }, TEAM, null))
      .toBe('Pick the winner of every game. A correct pick scores 1 point.');
    expect(formatContestRules({ contestType: ContestType.PICK_EM, mode: PickEmMode.CONFIDENCE, rankedTopN: null }, STRAIGHT_UP_SCORING, { tierCount: 0, rosterSize: null }, TEAM, null))
      .toBe('Pick the winner of every game, then rank each week’s picks by confidence. A correct pick scores its confidence rank in points.');
  });

  it('reads a pool scored against the spread as picking the team that covers, with a game on the spread scoring nothing', () => {
    const againstTheSpread = { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin: 1, pickBasis: GamePickBasis.AGAINST_THE_SPREAD } } as const;
    expect(formatContestRules({ contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null }, againstTheSpread, { tierCount: 0, rosterSize: null }, TEAM, null))
      .toBe('Pick the team that covers the spread in every game. A game that lands exactly on the spread scores nothing. A correct pick scores 1 point.');
    expect(formatContestRules({ contestType: ContestType.PICK_EM, mode: PickEmMode.CONFIDENCE, rankedTopN: null }, againstTheSpread, { tierCount: 0, rosterSize: null }, TEAM, null))
      .toBe('Pick the team that covers the spread in every game, then rank each week’s picks by confidence. A game that lands exactly on the spread scores nothing. A correct pick scores its confidence rank in points.');
  });

  it('turns the mode field into pick\'em rules with no roster size or scores that count', () => {
    expect(parseContestRules({ ...SETUP_RULES_VALUES, pickEmMode: PickEmMode.CONFIDENCE }, ContestType.PICK_EM, NO_TIERS, TEAM))
      .toEqual({ configuration: { contestType: ContestType.PICK_EM, mode: PickEmMode.CONFIDENCE, rankedTopN: null, maxEntriesPerSquad: 1 }, error: null });
  });

  it('sends a ranked pick\'em\'s top N when the league\'s poll allows it, and refuses one above the poll size', () => {
    const RANKED: ContestRulesBounds = { limits: { ...RULES_LIMITS, rankedTopNMax: 25 }, fixedEntryLimit: null, tieredRosterChoices: [] };
    const ranked = (pickEmRankedTopN: string) => ({ ...SETUP_RULES_VALUES, pickEmRanked: true, pickEmRankedTopN });

    expect(parseContestRules(ranked('10'), ContestType.PICK_EM, RANKED, TEAM))
      .toEqual({ configuration: { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: 10, maxEntriesPerSquad: 1 }, error: null });
    expect(parseContestRules(ranked('26'), ContestType.PICK_EM, RANKED, TEAM))
      .toEqual({ configuration: null, error: 'Ranked in the top must be between 1 and 25.' });
  });

  it('sends no top N on a league with no poll, even when the form was left ranked', () => {
    expect(parseContestRules({ ...SETUP_RULES_VALUES, pickEmRanked: true, pickEmRankedTopN: '25' }, ContestType.PICK_EM, NO_TIERS, TEAM).configuration)
      .toMatchObject({ rankedTopN: null });
  });

  it('fills the ranked box and its top N from a saved ranked pick\'em', () => {
    expect(toContestRulesValues({ contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: 25, maxEntriesPerSquad: 1 }, SETUP_RULES_VALUES))
      .toMatchObject({ pickEmRanked: true, pickEmRankedTopN: '25' });
  });

  it('fills only the mode and entry limit from saved pick\'em rules, keeping the roster fields as they were', () => {
    const current = { ...SETUP_RULES_VALUES, countedScores: '5', rosterSize: '8' };
    expect(toContestRulesValues({ contestType: ContestType.PICK_EM, mode: PickEmMode.CONFIDENCE, maxEntriesPerSquad: 2, rankedTopN: null }, current))
      .toEqual({ ...current, pickEmMode: PickEmMode.CONFIDENCE, maxEntriesPerTeam: '2', unlimitedEntries: false });
  });
});

describe('survivor rules', () => {
  const TEAM = sportVocabulary(Sport.FOOTBALL).participant;

  const ONE_LIFE = { contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: true } as const;

  it('names survivor and reads its rules as one winner a week, each team once (until all are picked where the contest allows it), out after a loss', () => {
    expect(formatContestTypeName(ContestType.SURVIVOR)).toBe('Survivor');
    expect(formatContestRules(ONE_LIFE, NO_SETTINGS_SCORING, { tierCount: 0, rosterSize: null }, TEAM, null)).toBe(
      'Pick one team to win each week, and never the same team twice until every team has been picked. A loss, a tie or a week not submitted by its first kickoff puts the entry out; the last entries standing win.',
    );
    expect(formatContestRules({ ...ONE_LIFE, reuseTeamsOnceAllUsed: false }, NO_SETTINGS_SCORING, { tierCount: 0, rosterSize: null }, TEAM, null)).toBe(
      'Pick one team to win each week, and never the same team twice. A loss, a tie or a week not submitted by its first kickoff puts the entry out; the last entries standing win.',
    );
    expect(describeSurvivorRules(ONE_LIFE)).toBe(formatContestRules(ONE_LIFE, NO_SETTINGS_SCORING, { tierCount: 0, rosterSize: null }, TEAM, null));
  });

  it('mentions the second life only in a two-life survivor contest, where a loss costs a life and a second puts the entry out', () => {
    expect(formatContestRules({ ...ONE_LIFE, lives: 2 }, NO_SETTINGS_SCORING, { tierCount: 0, rosterSize: null }, TEAM, null)).toBe(
      'Pick one team to win each week, and never the same team twice until every team has been picked. A loss, a tie or a week not submitted by its first kickoff costs a life. You can lose once and stay in; a second loss puts you out. The last entries standing win.',
    );
    expect(formatContestRules(ONE_LIFE, NO_SETTINGS_SCORING, { tierCount: 0, rosterSize: null }, TEAM, null)).not.toContain('lose once');
  });

  it('turns the Lives choice into the survivor rules\' lives and fills it back from the saved rules, and sends nothing while no setup has filled the lives', () => {
    expect(parseContestRules({ ...SETUP_RULES_VALUES, survivorLives: 2 }, ContestType.SURVIVOR, NO_TIERS, TEAM).configuration)
      .toEqual({ contestType: ContestType.SURVIVOR, reuseTeamsOnceAllUsed: true, lives: 2, maxEntriesPerSquad: 1 });
    expect(toContestRulesValues({ ...ONE_LIFE, lives: 2, maxEntriesPerSquad: 1 }, SETUP_RULES_VALUES))
      .toEqual({ ...SETUP_RULES_VALUES, survivorLives: 2 });
    // Saved rules always carry their lives: the form shows the contest's own, never a value of its own.
    expect(toContestRulesValues({ ...ONE_LIFE, maxEntriesPerSquad: 1 }, { ...SETUP_RULES_VALUES, survivorLives: 2 }).survivorLives).toBe(1);
    expect(parseContestRules({ ...SETUP_RULES_VALUES, survivorLives: null }, ContestType.SURVIVOR, NO_TIERS, TEAM))
      .toEqual({ configuration: null, error: 'Choose a setup to start from.' });
  });

  it('turns the rules fields into survivor rules with the lives, the team reuse setting and the entry limit, and fills them back', () => {
    expect(parseContestRules({ ...SETUP_RULES_VALUES, maxEntriesPerTeam: '2' }, ContestType.SURVIVOR, NO_TIERS, TEAM))
      .toEqual({ configuration: { contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: true, maxEntriesPerSquad: 2 }, error: null });
    expect(parseContestRules({ ...SETUP_RULES_VALUES, survivorReuseTeams: false }, ContestType.SURVIVOR, NO_TIERS, TEAM).configuration)
      .toEqual({ contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: false, maxEntriesPerSquad: 1 });
    // Saved rules always carry the reuse setting: the form shows the contest's, whatever it held.
    expect(toContestRulesValues({ ...ONE_LIFE, maxEntriesPerSquad: null }, { ...SETUP_RULES_VALUES, survivorReuseTeams: false }))
      .toEqual({ ...SETUP_RULES_VALUES, survivorReuseTeams: true, unlimitedEntries: true });
    expect(toContestRulesValues({ ...ONE_LIFE, reuseTeamsOnceAllUsed: false, maxEntriesPerSquad: 1 }, SETUP_RULES_VALUES))
      .toEqual({ ...SETUP_RULES_VALUES, survivorReuseTeams: false });
  });
});

describe('squares rules', () => {
  const TEAM = sportVocabulary(Sport.FOOTBALL).participant;

  it('names squares, and reads its rules as boxes on a grid won by last digits', () => {
    expect(formatContestTypeName(ContestType.SQUARES)).toBe('Squares');
    expect(formatContestRules({ contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 }, NO_SETTINGS_SCORING, { tierCount: 0, rosterSize: null }, TEAM, null)).toBe(
      'Claim up to 10 boxes on a 10x10 grid. The numbers are drawn when the grid fills or 5 minutes before kickoff, and the box matching the last digit of each team\'s score wins each quarter and the final score.',
    );
  });

  it('turns the rules fields into squares rules with the box limit, and refuses a limit past the grid', () => {
    expect(parseContestRules({ ...SETUP_RULES_VALUES, maxSquaresPerEntry: '5' }, ContestType.SQUARES, NO_TIERS, TEAM))
      .toEqual({ configuration: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 5, maxEntriesPerSquad: 1 }, error: null });
    expect(parseContestRules({ ...SETUP_RULES_VALUES, maxSquaresPerEntry: '101' }, ContestType.SQUARES, NO_TIERS, TEAM))
      .toEqual({ configuration: null, error: 'Boxes per entry must be between 1 and 100.' });
    expect(toContestRulesValues({ contestType: ContestType.SQUARES, maxSquaresPerEntry: 4, maxEntriesPerSquad: 1 }, SETUP_RULES_VALUES))
      .toEqual({ ...SETUP_RULES_VALUES, maxSquaresPerEntry: '4' });
  });
});

describe('bracket rules', () => {
  const TEAM = sportVocabulary(Sport.BASKETBALL).participant;

  it('names a full bracket contest Bracket and reads its rules as every game picked to the final before the first game', () => {
    expect(formatContestTypeName(ContestType.BRACKET)).toBe('Bracket');
    expect(formatContestRules({ contestType: ContestType.BRACKET }, NO_SETTINGS_SCORING, { tierCount: 4, rosterSize: null }, TEAM, null))
      .toBe('Fill in the whole bracket before the first game: pick the winner of every game, all the way to the final.');
  });

  it('turns the bracket fields into bracket rules carrying only the entry limit', () => {
    expect(parseContestRules({ ...SETUP_RULES_VALUES, maxEntriesPerTeam: '3' }, ContestType.BRACKET, NO_TIERS, TEAM))
      .toEqual({ configuration: { contestType: ContestType.BRACKET, maxEntriesPerSquad: 3 }, error: null });
    expect(parseContestRules({ ...SETUP_RULES_VALUES, unlimitedEntries: true }, ContestType.BRACKET, NO_TIERS, TEAM))
      .toEqual({ configuration: { contestType: ContestType.BRACKET, maxEntriesPerSquad: null }, error: null });
  });

  it('fills the entry limit from saved bracket rules, keeping every other format\'s fields', () => {
    const current = { ...SETUP_RULES_VALUES, countedScores: '5', rosterSize: '8' };
    expect(toContestRulesValues({ contestType: ContestType.BRACKET, maxEntriesPerSquad: null }, current))
      .toEqual({ ...current, maxEntriesPerTeam: '1', unlimitedEntries: true });
  });
});

describe('Create contest wording', () => {
  it('says entries per member as a phrase a member reads', () => {
    expect(formatEntriesPerTeamSentence(1)).toBe('1 entry per member');
    expect(formatEntriesPerTeamSentence(3)).toBe('3 entries per member');
    expect(formatEntriesPerTeamSentence(null)).toBe('No limit on entries per member');
  });
});
