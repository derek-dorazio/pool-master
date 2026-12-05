import { ContestRulesWithEntryLimitSchema, ContestType, PickEmMode, canFillBudgetRoster, contestRulesLimits, rankedTopNUnavailable, storedContestRules, survivorLivesOf } from '@poolmaster/shared/domain';

describe('canFillBudgetRoster', () => {
  it('fits when the cheapest golfers for every place cost exactly the cap', () => {
    expect(canFillBudgetRoster([9_000, 3_000, 2_000], 2, 5_000)).toBe(true);
  });

  it('refuses when even the cheapest golfers for every place cost more than the cap', () => {
    expect(canFillBudgetRoster([9_000, 3_000, 2_001], 2, 5_000)).toBe(false);
  });

  it('sums cent prices exactly, so three thirds of a dollar cap fit without float drift', () => {
    expect(canFillBudgetRoster([33.34, 33.33, 33.33], 3, 100)).toBe(true);
  });

  it('refuses a roster larger than the priced field, since its places cannot all be filled', () => {
    expect(canFillBudgetRoster([100, 100], 3, 50_000)).toBe(false);
  });
});

describe('storedContestRules', () => {
  it('writes a survivor\'s defaults in when its request names none: one life, and teams usable again once all are used', () => {
    expect(storedContestRules({ contestType: ContestType.SURVIVOR })).toEqual({ contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: true });
  });

  it('keeps a survivor\'s own lives and reuse choice', () => {
    expect(storedContestRules({ contestType: ContestType.SURVIVOR, lives: 2, reuseTeamsOnceAllUsed: false }))
      .toEqual({ contestType: ContestType.SURVIVOR, lives: 2, reuseTeamsOnceAllUsed: false });
  });

  it('stores every other contest type\'s rules as given', () => {
    const squares = { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 } as const;
    expect(storedContestRules(squares)).toBe(squares);
  });
});

describe('survivorLivesOf', () => {
  it('reads a survivor contest\'s lives, 1 when its rules name none, and 1 for any other format', () => {
    expect(survivorLivesOf({ contestType: ContestType.SURVIVOR, lives: 2 })).toBe(2);
    expect(survivorLivesOf({ contestType: ContestType.SURVIVOR })).toBe(1);
    expect(survivorLivesOf({ contestType: ContestType.BRACKET })).toBe(1);
    expect(survivorLivesOf(null)).toBe(1);
  });
});

describe('the retired bracket start round and tiers used', () => {
  it('drops a starting round sent with bracket rules, so every bracket is picked from the first round to the final', () => {
    expect(ContestRulesWithEntryLimitSchema.parse({ contestType: ContestType.BRACKET, startsAtRound: 3 })).toEqual({ contestType: ContestType.BRACKET });
  });

  it('drops the tiers used sent with tiered rules, so a tiered entry picks from every tier of the event', () => {
    expect(ContestRulesWithEntryLimitSchema.parse({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4, tiersUsed: 4 }))
      .toEqual({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 });
  });
});

describe('ranked pick\'em top N limits', () => {
  const pickEm = (rankedTopN: number | null) => ({ contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN } as const);

  it('offers a top N up to the league\'s poll size, and none for a league with no poll', () => {
    expect(contestRulesLimits(25).rankedTopNMax).toBe(25);
    expect(contestRulesLimits(null).rankedTopNMax).toBeNull();
  });

  it('refuses a top N on a league with no poll, or above its poll size, and accepts one within it or none', () => {
    expect(rankedTopNUnavailable(pickEm(10), contestRulesLimits(null))).toBe(true);
    expect(rankedTopNUnavailable(pickEm(26), contestRulesLimits(25))).toBe(true);
    expect(rankedTopNUnavailable(pickEm(25), contestRulesLimits(25))).toBe(false);
    expect(rankedTopNUnavailable(pickEm(null), contestRulesLimits(null))).toBe(false);
  });

  it('stores a pick\'em with no top N as null, so an old contest reads every game', () => {
    expect(storedContestRules({ contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP })).toMatchObject({ rankedTopN: null });
  });
});
