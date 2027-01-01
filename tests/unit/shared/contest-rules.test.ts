import { budgetRosterSizes, contestEntryRefusal, teamEntryRefusal, contestHasEntryRoom, ContestRulesRequestSchema, ContestType, contestRulesProblem, PickEmMode, canFillBudgetRoster, contestRulesLimits, rankedTopNUnavailable, storedContestRules, survivorLivesOf } from '@poolmaster/shared/domain';
import { contestTypeDefinitions, typeDefinitionOf } from '../../support/contest-type-definitions';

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
  it('reads a survivor contest\'s lives from its rules, and 1 for any other format or a contest with no rules', () => {
    expect(survivorLivesOf({ contestType: ContestType.SURVIVOR, lives: 2, reuseTeamsOnceAllUsed: true })).toBe(2);
    expect(survivorLivesOf({ contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: true })).toBe(1);
    expect(survivorLivesOf({ contestType: ContestType.BRACKET })).toBe(1);
    expect(survivorLivesOf(null)).toBe(1);
  });
});

describe('the retired bracket start round and tiers used', () => {
  it('drops a starting round sent with bracket rules, so every bracket is picked from the first round to the final', () => {
    expect(ContestRulesRequestSchema.parse({ contestType: ContestType.BRACKET, startsAtRound: 3, maxEntriesPerSquad: null })).toEqual({ contestType: ContestType.BRACKET, maxEntriesPerSquad: null });
  });

  it('drops the tiers used sent with tiered rules, so a tiered entry picks from every tier of the event', () => {
    expect(ContestRulesRequestSchema.parse({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4, tiersUsed: 4, maxEntriesPerSquad: null }))
      .toEqual({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4, maxEntriesPerSquad: null });
  });
});

describe('ranked pick\'em top N limits', () => {
  const pickEm = (rankedTopN: number | null) => ({ contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN } as const);

  it('takes a budget roster of 3 to 12 picks and no fewer or more, and names the fewest in the limits a form reads (#4428)', () => {
    const accepted = Array.from({ length: 14 }, (_, size) => size).filter((rosterSize) => ContestRulesRequestSchema.safeParse({ contestType: ContestType.BUDGET_PICK, rosterSize, countedScores: 1, maxEntriesPerSquad: null }).success);

    expect(accepted).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(budgetRosterSizes()).toEqual(accepted);
    expect(contestRulesLimits(contestTypeDefinitions.allDefinitions(), null)).toMatchObject({ rosterSizeMin: 3, rosterSizeMax: 12 });
  });

  it('offers a top N up to the league\'s poll size, and none for a league with no poll', () => {
    expect(contestRulesLimits(contestTypeDefinitions.allDefinitions(), 25).rankedTopNMax).toBe(25);
    expect(contestRulesLimits(contestTypeDefinitions.allDefinitions(), null).rankedTopNMax).toBeNull();
  });

  it('refuses a top N on a league with no poll, or above its poll size, and accepts one within it or none', () => {
    expect(rankedTopNUnavailable(pickEm(10), contestRulesLimits(contestTypeDefinitions.allDefinitions(), null))).toBe(true);
    expect(rankedTopNUnavailable(pickEm(26), contestRulesLimits(contestTypeDefinitions.allDefinitions(), 25))).toBe(true);
    expect(rankedTopNUnavailable(pickEm(25), contestRulesLimits(contestTypeDefinitions.allDefinitions(), 25))).toBe(false);
    expect(rankedTopNUnavailable(pickEm(null), contestRulesLimits(contestTypeDefinitions.allDefinitions(), null))).toBe(false);
  });

  it('stores a pick\'em with no top N as null, so an old contest reads every game', () => {
    expect(storedContestRules({ contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP })).toMatchObject({ rankedTopN: null });
  });
});

describe('contestRulesProblem (#2626)', () => {
  it('finds an entry limit other than the one the contest type fixes, unlimited included, and passes the fixed one', () => {
    expect(contestRulesProblem({ contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 }, 2, typeDefinitionOf(ContestType.SQUARES))).toEqual({ kind: 'ENTRY_LIMIT_NOT_FIXED', fixedEntryLimit: 1 });
    expect(contestRulesProblem({ contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 }, null, typeDefinitionOf(ContestType.SQUARES))).toEqual({ kind: 'ENTRY_LIMIT_NOT_FIXED', fixedEntryLimit: 1 });
    expect(contestRulesProblem({ contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 }, 1, typeDefinitionOf(ContestType.SQUARES))).toBeNull();
  });

  it('finds a draw that counts more scores than it deals each entry, and passes one that counts them all', () => {
    expect(contestRulesProblem({ contestType: ContestType.RANDOM_DRAW, picksPerEntry: 1, countedScores: 3 }, null, typeDefinitionOf(ContestType.RANDOM_DRAW)))
      .toEqual({ kind: 'DRAW_COUNTS_MORE_THAN_IT_DEALS', countedScores: 3, picksPerEntry: 1 });
    expect(contestRulesProblem({ contestType: ContestType.RANDOM_DRAW, picksPerEntry: 3, countedScores: 3 }, null, typeDefinitionOf(ContestType.RANDOM_DRAW))).toBeNull();
  });

  it('finds a budget contest that counts more scores than its roster holds, and passes one that counts them all', () => {
    expect(contestRulesProblem({ contestType: ContestType.BUDGET_PICK, rosterSize: 4, countedScores: 5 }, 2, typeDefinitionOf(ContestType.BUDGET_PICK)))
      .toEqual({ kind: 'BUDGET_COUNTS_MORE_THAN_ITS_ROSTER', countedScores: 5, rosterSize: 4 });
    expect(contestRulesProblem({ contestType: ContestType.BUDGET_PICK, rosterSize: 4, countedScores: 4 }, 2, typeDefinitionOf(ContestType.BUDGET_PICK))).toBeNull();
  });
});

describe('the entries-per-team limit a rules request sends (#2626)', () => {
  it('refuses a request that leaves the limit out, so an edit to unlimited can never read as no change', () => {
    expect(ContestRulesRequestSchema.safeParse({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 }).success).toBe(false);
  });

  it('takes null as unlimited and a whole number of at least 1 as the limit', () => {
    expect(ContestRulesRequestSchema.parse({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4, maxEntriesPerSquad: null }))
      .toMatchObject({ maxEntriesPerSquad: null });
    expect(ContestRulesRequestSchema.parse({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4, maxEntriesPerSquad: 3 }))
      .toMatchObject({ maxEntriesPerSquad: 3 });
  });
});

describe('contestHasEntryRoom', () => {
  it('takes another entry until every entry the contest holds reaches its cap, and always without a cap (#3133)', () => {
    expect(contestHasEntryRoom(9, 10)).toBe(true);
    expect(contestHasEntryRoom(10, 10)).toBe(false);
    expect(contestHasEntryRoom(11, 10)).toBe(false);
    expect(contestHasEntryRoom(500, null)).toBe(true);
  });
});

describe('contestEntryRefusal', () => {
  const canEnter = { entriesOpen: true, hasTeam: true, teamEntryCount: 1, maxEntriesPerSquad: 2, allEntryCount: 9, entriesPerContest: 10 };

  it('gives no reason to a team with an entry left in an open contest with room, or where neither limit is set', () => {
    expect(contestEntryRefusal(canEnter)).toBeNull();
    expect(contestEntryRefusal({ ...canEnter, teamEntryCount: 500, maxEntriesPerSquad: null, allEntryCount: 500, entriesPerContest: null })).toBeNull();
  });

  it('gives the first reason that holds: closed, then no team, then the team\'s entries used, then the contest full (#4445)', () => {
    const full = { ...canEnter, allEntryCount: 10 };
    const used = { ...full, teamEntryCount: 2 };
    const noTeam = { ...used, hasTeam: false };

    expect(contestEntryRefusal(full)).toBe('CONTEST_FULL');
    expect(contestEntryRefusal(used)).toBe('TEAM_ENTRIES_USED');
    expect(contestEntryRefusal(noTeam)).toBe('NO_TEAM');
    expect(contestEntryRefusal({ ...noTeam, entriesOpen: false })).toBe('ENTRIES_CLOSED');
  });
});

describe('teamEntryRefusal', () => {
  const mayEnter = { entriesOpen: true, hasTeam: true, teamEntryCount: 1, maxEntriesPerSquad: 2 };

  it('gives no reason to a team with an entry left in an open contest, and otherwise the first that holds: closed, then no team, then the team\'s entries used', () => {
    const used = { ...mayEnter, teamEntryCount: 2 };
    const noTeam = { ...used, hasTeam: false };

    expect([mayEnter, used, noTeam, { ...noTeam, entriesOpen: false }].map(teamEntryRefusal)).toEqual([null, 'TEAM_ENTRIES_USED', 'NO_TEAM', 'ENTRIES_CLOSED']);
  });
});
