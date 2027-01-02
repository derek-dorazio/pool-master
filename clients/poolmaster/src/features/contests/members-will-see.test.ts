import { ContestType, GamePickBasis, PickEmMode, ScoringDefinition, Sport, sportVocabulary } from '@poolmaster/contract';
import { describe, expect, it } from 'vitest';
import { membersWillSeeRules } from './members-will-see';

const NO_TIERS = { tierCount: 0, rosterSize: null };
const TEAM = sportVocabulary(Sport.FOOTBALL).participant;
const GOLFER = sportVocabulary(Sport.GOLF).participant;
const context = (participant = TEAM) => ({ participant, salaryCap: null, tiers: NO_TIERS, games: { canEndTied: false, periods: null }, byeCountsAsWin: false });
const PICK_EM = { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null, maxEntriesPerSquad: 1 } as const;

describe('membersWillSeeRules', () => {
  it('reads a stroke-play contest\'s rules, what a round not played adds from its own scoring, and its entry limit', () => {
    const golf = { scoringDefinition: ScoringDefinition.STROKES_TO_PAR_TOTAL, settings: { unplayedRoundToPar: 8 } } as const;
    expect(membersWillSeeRules({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4, maxEntriesPerSquad: 1 }, { scoring: null, draft: golf }, context(GOLFER)))
      .toBe('Pick 1 golfer from each of the event\'s tiers. The best 4 scores count. Each round a golfer does not play, after a missed cut or a withdrawal, counts as 8 over par. 1 entry per member.');
  });

  it('words a pick\'em with the scoring it will have, its pick basis and its points for a correct pick', () => {
    const againstTheSpread = { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin: 2, pickBasis: GamePickBasis.AGAINST_THE_SPREAD } } as const;
    expect(membersWillSeeRules(PICK_EM, { scoring: null, draft: againstTheSpread }, context()))
      .toBe('Pick the team that covers the spread in every game. A game that lands exactly on the spread scores nothing. A correct pick scores 2 points. 1 entry per member.');
  });

  it('refuses a pick\'em whose draft scoring carries no pick\'em settings, a pairing its setup never answers, rather than wording less', () => {
    expect(() => membersWillSeeRules(PICK_EM, { scoring: null, draft: { scoringDefinition: ScoringDefinition.CORRECT_PICK } }, context()))
      .toThrow('A pick\'em\'s rules came with CORRECT_PICK scoring and no pick\'em settings');
  });

  it('adds the sent scoring settings in words after the rules, as a bracket\'s round points', () => {
    const knockout = { scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS, settings: { pointsPerWin: 1, roundMultiplier: 1, upsetBonusPerSeed: 0 } } as const;
    expect(membersWillSeeRules({ contestType: ContestType.BRACKET, maxEntriesPerSquad: null }, { scoring: knockout, draft: knockout }, context()))
      .toBe('Fill in the whole bracket before play starts: pick every winner, all the way to the final. A win scores 1 point in the first round, the same in every round. No limit on entries per member.');
  });
});
