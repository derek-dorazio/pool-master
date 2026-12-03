import {
  PARTICIPANT_SCORING_DEFINITIONS,
  ScoringFamily,
  ContestType,
  parseContestScoringSettings,
  type ContestRules,
} from '@poolmaster/shared/domain';
import {
  applySettledContestStandings,
  applySettledContestTotals,
  rankContestTotals,
  buildContestEntryStanding,
  participantScoreDetailFor,
  rankContestEntryStandings,
  hasUpsetBonus,
  resolveContestCountingRule,
  resolveContestScoringDefinition,
  resolveLineupSize,
  type ParticipantScore,
} from '../../../packages/core-api/src/modules/contests/contest-leaderboard-calculator';

describe('a participant score\'s family detail', () => {
  it('returns the detail of the family asked for, unplayed rounds and all', () => {
    const detail = participantScoreDetailFor(ScoringFamily.STROKE_PLAY, {
      scoringFamily: ScoringFamily.STROKE_PLAY,
      unplayedRoundNumbers: [3, 4],
    });

    expect(detail.unplayedRoundNumbers).toEqual([3, 4]);
  });

  it('throws when the detail is another family\'s, since a contest scores with one family only', () => {
    expect(() => participantScoreDetailFor(ScoringFamily.STROKE_PLAY, { scoringFamily: ScoringFamily.FINISH_POSITION }))
      .toThrow('Expected STROKE_PLAY score detail, got FINISH_POSITION');
  });
});

describe('contest scoring definition', () => {
  // Each rule is read the way the adapter reads a stored row: its id and config through the
  // definition's settings schema.
  const configuration = (rules: Array<{ participantScoringDefinitionId: string; config?: unknown; sortOrder: number; active: boolean }>) => ({
    configJson: null,
    coverage: { slotDefinitionIds: ['def-tournament'] },
    tiebreaker: null,
    participantScoringRules: rules.map((rule) => ({
      sortOrder: rule.sortOrder,
      active: rule.active,
      scoring: parseContestScoringSettings(rule.participantScoringDefinitionId, 'config' in rule ? rule.config : {}),
    })),
  });

  it('reads the definition off the first active participant scoring rule', () => {
    expect(resolveContestScoringDefinition(configuration([
      { participantScoringDefinitionId: 'RETIRED_DEFINITION', sortOrder: 1, active: false },
      { participantScoringDefinitionId: 'GOLF_RELATIVE_TO_PAR_TOTAL', config: { unplayedRoundToPar: 8 }, sortOrder: 2, active: true },
    ]))).toEqual({
      ok: true,
      id: 'GOLF_RELATIVE_TO_PAR_TOTAL',
      definition: PARTICIPANT_SCORING_DEFINITIONS.GOLF_RELATIVE_TO_PAR_TOTAL,
      coverage: { slotDefinitionIds: ['def-tournament'] },
      scoring: { participantScoringDefinitionId: 'GOLF_RELATIVE_TO_PAR_TOTAL', config: { unplayedRoundToPar: 8 } },
    });
  });

  it('reads the active rule with the lowest sort order when several are active, whatever their stored order', () => {
    const resolution = resolveContestScoringDefinition(configuration([
      { participantScoringDefinitionId: 'GOLF_RELATIVE_TO_PAR_TOTAL', config: { unplayedRoundToPar: 8 }, sortOrder: 2, active: true },
      { participantScoringDefinitionId: 'FINISH_POSITION_POINTS', config: { pointsTable: [3, 2, 1], didNotFinishPoints: 0 }, sortOrder: 1, active: true },
    ]));

    expect(resolution).toMatchObject({ ok: true, id: 'FINISH_POSITION_POINTS' });
  });

  it('carries the rule\'s settings to scoring, with keys retired before settings were typed dropped', () => {
    const resolution = resolveContestScoringDefinition(configuration([
      { participantScoringDefinitionId: 'GOLF_RELATIVE_TO_PAR_TOTAL', config: { unplayedRoundToPar: 8, cutRule: { type: 'FIXED_SCORE', fixedScore: 80 } }, sortOrder: 1, active: true },
    ]));

    expect(resolution).toMatchObject({ ok: true, scoring: { participantScoringDefinitionId: 'GOLF_RELATIVE_TO_PAR_TOTAL', config: { unplayedRoundToPar: 8 } } });
  });

  it.each([['an array', []], ['a string', 'points'], ['null', null]])(
    'refuses to rank by a rule whose settings are %s rather than a settings object, as SETTINGS_INVALID',
    (_label, config) => {
      expect(resolveContestScoringDefinition(configuration([
        { participantScoringDefinitionId: 'GOLF_RELATIVE_TO_PAR_TOTAL', config, sortOrder: 1, active: true },
      ]))).toEqual({ ok: false, reason: 'SETTINGS_INVALID' });
    },
  );

  // #246 — the golf fallback is gone: every configuration carries a rule, so a missing one
  // is a defect to surface, not a cue to assume golf stroke play.
  it('reports a missing configuration, or one with no active scoring rule, as RULE_MISSING rather than assuming golf', () => {
    expect(resolveContestScoringDefinition(configuration([])))
      .toEqual({ ok: false, reason: 'RULE_MISSING' });
    expect(resolveContestScoringDefinition(configuration([
      { participantScoringDefinitionId: 'GOLF_RELATIVE_TO_PAR_TOTAL', sortOrder: 1, active: false },
    ]))).toEqual({ ok: false, reason: 'RULE_MISSING' });
    expect(resolveContestScoringDefinition(null)).toEqual({ ok: false, reason: 'RULE_MISSING' });
  });

  it('refuses to rank by a definition the registry does not know, rather than guessing its direction', () => {
    expect(resolveContestScoringDefinition(configuration([
      { participantScoringDefinitionId: 'TEAM_WIN_POINTS', sortOrder: 1, active: true },
    ]))).toEqual({ ok: false, reason: 'DEFINITION_UNKNOWN' });
  });
});

describe('contest leaderboard ranking direction', () => {
  const entry = (entryId: string, entryNumber: number, score: number | null) => ({
    entryId,
    entryName: entryId,
    entryNumber,
    squadId: `squad-${entryId}`,
    squadName: `Squad ${entryId}`,
    score,
    position: null,
    displayPosition: null,
    countingPickLimit: 2,
    scoredPickCount: 2,
    tiebreakerValue: null,
    picks: [],
  });
  const entries = [entry('high', 1, 4), entry('low', 2, -6), entry('unscored', 3, null)];

  it('puts the lowest total in first position when lower is better, with unscored entries unranked', () => {
    const ranked = rankContestEntryStandings(entries, 'LOWER_IS_BETTER', null);

    expect(ranked.map((row) => [row.entryId, row.position])).toEqual([
      ['low', 1],
      ['high', 2],
      ['unscored', null],
    ]);
  });

  it('puts the highest total in first position when higher is better', () => {
    const ranked = rankContestEntryStandings(entries, 'HIGHER_IS_BETTER', null);

    expect(ranked.map((row) => [row.entryId, row.position])).toEqual([
      ['high', 1],
      ['low', 2],
      ['unscored', null],
    ]);
  });
});

describe('contest tiebreaker on tied totals', () => {
  const entry = (entryId: string, entryNumber: number, score: number | null, tiebreakerValue: number | null) => ({
    entryId,
    entryName: entryId,
    entryNumber,
    squadId: `squad-${entryId}`,
    squadName: `Squad ${entryId}`,
    score,
    tiebreakerValue,
    position: null,
    displayPosition: null,
    countingPickLimit: 2,
    scoredPickCount: 2,
    picks: [],
  });

  it('orders entries tied on score by the guess closest to the actual value, the closer one placed first', () => {
    const ranked = rankContestEntryStandings(
      [entry('far', 1, -6, -20), entry('close', 2, -6, -11), entry('ahead', 3, -9, -30)],
      'LOWER_IS_BETTER',
      -12,
    );

    expect(ranked.map((row) => [row.entryId, row.displayPosition])).toEqual([
      ['ahead', '1'],
      ['close', '2'],
      ['far', '3'],
    ]);
  });

  it('keeps entries tied on score and on the distance of their guess sharing the place', () => {
    const ranked = rankContestEntryStandings(
      [entry('under', 1, -6, -14), entry('over', 2, -6, -10)],
      'LOWER_IS_BETTER',
      -12,
    );

    expect(ranked.map((row) => [row.entryId, row.displayPosition])).toEqual([
      ['under', 'T1'],
      ['over', 'T1'],
    ]);
  });

  it('ranks an entry with no guess after every tied entry with one', () => {
    const ranked = rankContestEntryStandings(
      [entry('none', 1, 10, null), entry('guessed', 2, 10, 50)],
      'HIGHER_IS_BETTER',
      12,
    );

    expect(ranked.map((row) => [row.entryId, row.displayPosition])).toEqual([
      ['guessed', '1'],
      ['none', '2'],
    ]);
  });

  it('leaves tied entries sharing the place while the actual value is not known, or the contest has no tiebreaker', () => {
    const ranked = rankContestEntryStandings(
      [entry('a', 1, -6, -11), entry('b', 2, -6, -20)],
      'LOWER_IS_BETTER',
      null,
    );

    expect(ranked.map((row) => [row.entryId, row.displayPosition])).toEqual([
      ['a', 'T1'],
      ['b', 'T1'],
    ]);
  });
});

// #246 — a settled contest reads its frozen standings, whatever the live scores now say.
describe('settled contest standings', () => {
  const entry = (entryId: string, entryNumber: number, score: number | null, position: number | null) => ({
    entryId,
    entryName: `Entry ${entryNumber}`,
    entryNumber,
    squadId: `squad-${entryNumber}`,
    squadName: `Squad ${entryNumber}`,
    score,
    position,
    displayPosition: position === null ? null : String(position),
    countingPickLimit: 2,
    scoredPickCount: 2,
    tiebreakerValue: null,
    picks: [],
  });

  it('takes each entry\'s rank, total and scored pick count from its standing, keeps the counting rule\'s N it is read under, and orders by the frozen rank', () => {
    // Live, entry-b leads (a correction arrived after settlement); frozen, entry-a won.
    const live = [entry('entry-b', 2, -12, 1), entry('entry-a', 1, -3, 2), entry('entry-c', 3, null, null)];
    const settled = applySettledContestStandings(live, [
      { contestEntryId: 'entry-a', position: 1, displayPosition: '1', scoredPickCount: 6, score: -9 },
      { contestEntryId: 'entry-b', position: 2, displayPosition: '2', scoredPickCount: 5, score: -7 },
      { contestEntryId: 'entry-c', position: null, displayPosition: null, scoredPickCount: 0, score: null },
    ]);

    expect(settled.map((row) => [row.entryId, row.position, row.displayPosition, row.score, row.countingPickLimit, row.scoredPickCount]))
      .toEqual([
        ['entry-a', 1, '1', -9, 2, 6],
        ['entry-b', 2, '2', -7, 2, 5],
        ['entry-c', null, null, null, 2, 0],
      ]);
  });

  it('keeps an entry with no standing on its live values, after every settled entry', () => {
    const settled = applySettledContestStandings(
      [entry('late', 1, -20, 1), entry('entry-a', 2, -3, 2)],
      [{ contestEntryId: 'entry-a', position: 1, displayPosition: '1', scoredPickCount: 2, score: -3 }],
    );

    expect(settled.map((row) => [row.entryId, row.position, row.score])).toEqual([
      ['entry-a', 1, -3],
      ['late', 1, -20],
    ]);
  });
});

describe('settled contest standings — order among equals', () => {
  const live = (entryId: string, entryNumber: number, entryName: string) => ({
    entryId, entryName, entryNumber, squadId: 's', squadName: 'S', score: null, position: null, displayPosition: null,
    countingPickLimit: 1, scoredPickCount: 0, tiebreakerValue: null, picks: [],
  });

  it('orders entries sharing a frozen place by entry number, then name, then id', () => {
    const tied = { position: 1, displayPosition: 'T1', countingPickLimit: 1, scoredPickCount: 1, score: 5 };
    const settled = applySettledContestStandings(
      [live('d', 2, 'Alpha'), live('c', 1, 'Bravo'), live('b', 1, 'Alpha'), live('a', 1, 'Alpha')],
      ['a', 'b', 'c', 'd'].map((contestEntryId) => ({ contestEntryId, ...tied })),
    );

    expect(settled.map((row) => row.entryId)).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('contest counting rule', () => {
  const config = (configJson: ContestRules | null) => ({
    configJson,
    coverage: { slotDefinitionIds: ['def-tournament'] },
    tiebreaker: null,
    participantScoringRules: [],
  });

  it('counts the best countedScores golfers of a tiered contest', () => {
    expect(resolveContestCountingRule(config({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 })))
      .toEqual({ type: 'BEST_N', count: 4 });
  });

  it('counts the best countedScores golfers of a budget contest, the same as a tiered one', () => {
    expect(resolveContestCountingRule(config({ contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 6 })))
      .toEqual({ type: 'BEST_N', count: 6 });
  });

  it('has no counting rule when the configuration has no rules, or there is no configuration', () => {
    expect(resolveContestCountingRule(config(null))).toBeNull();
    expect(resolveContestCountingRule(null)).toBeNull();
  });
});

describe('whether a contest scores an upset bonus', () => {
  it('is true for a knockout contest whose bonus rule is the seed difference', () => {
    expect(hasUpsetBonus({ participantScoringDefinitionId: 'KNOCKOUT_ROUND_POINTS', config: { roundValues: [1, 2], upsetBonus: { rule: 'SEED_DIFFERENCE', multiplier: 1 } } })).toBe(true);
  });

  it('is false for a knockout contest with the bonus off', () => {
    expect(hasUpsetBonus({ participantScoringDefinitionId: 'KNOCKOUT_ROUND_POINTS', config: { roundValues: [1, 2], upsetBonus: { rule: 'NONE' } } })).toBe(false);
  });

  it('is false for every other scoring definition, which has no upset bonus', () => {
    expect(hasUpsetBonus({ participantScoringDefinitionId: 'GOLF_RELATIVE_TO_PAR_TOTAL', config: { unplayedRoundToPar: 8 } })).toBe(false);
  });
});

describe('a full entry\'s pick count, the M of "best N of M"', () => {
  const tieredField = (tierIds: (string | null)[]) => tierIds.map((sportEventSlotTierId) => ({
    valuation: sportEventSlotTierId ? { sportEventSlotTierId } : null,
  })) as Parameters<typeof resolveLineupSize>[1];

  it('is a budget contest\'s roster size', () => {
    expect(resolveLineupSize({ contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4 }, [])).toBe(6);
  });

  it('is a random draw\'s picks per entry', () => {
    expect(resolveLineupSize({ contestType: ContestType.RANDOM_DRAW, picksPerEntry: 3, countedScores: 2 }, [])).toBe(3);
  });

  it('is a tiered contest\'s tiers in the event times its picks per tier', () => {
    const field = tieredField(['t1', 't1', 't2', 't3', null]);
    expect(resolveLineupSize({ contestType: ContestType.TIERED, picksPerTier: 2, countedScores: 4 }, field)).toBe(6);
  });

  it('is unknown for a tiered contest whose event is not tiered yet', () => {
    expect(resolveLineupSize({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 }, tieredField([null, null]))).toBeNull();
  });

  it('is unknown for a contest with no lineup rules', () => {
    expect(resolveLineupSize(null, [])).toBeNull();
    expect(resolveLineupSize({ contestType: ContestType.PICK_EM, mode: 'STRAIGHT_UP', againstTheSpread: false }, [])).toBeNull();
  });
});

describe('an entry\'s standing from its picks', () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 3, 9, 12, minute));
  const scores = (rows: Array<[string, string, number | null]>) => new Map<string, ParticipantScore>(
    rows.map(([id, name, score]) => [id, { sportEventParticipantId: id, name, score, detail: { scoringFamily: ScoringFamily.STROKE_PLAY, unplayedRoundNumbers: [] }, asOf: null }]),
  );
  const entry = (picks: Array<{ id: string; sep: string; slot?: number | null; minute?: number }>) => ({
    id: 'entry-1',
    entryNumber: 1,
    name: 'Sunday Charge',
    squadId: 'squad-1',
    squad: { name: 'Birdie Brigade' },
    tiebreakerValue: null,
    picks: picks.map((pick) => ({
      id: pick.id,
      sportEventParticipantId: pick.sep,
      pickedAt: at(pick.minute ?? 0),
      slot: pick.slot ?? null,
    })),
  });
  const best = (count: number) => ({ type: 'BEST_N' as const, count });

  it('sums the best N scores, lowest first when lower is better, and marks the rest dropped', () => {
    const field = scores([['a', 'Ace', -8], ['b', 'Bea', 2], ['c', 'Cal', -3], ['d', 'Dee', 5]]);

    const standing = buildContestEntryStanding(
      entry([{ id: 'p1', sep: 'a' }, { id: 'p2', sep: 'b' }, { id: 'p3', sep: 'c' }, { id: 'p4', sep: 'd' }]),
      field,
      best(2),
      'LOWER_IS_BETTER',
    );

    expect(standing.score).toBe(-11);
    expect(standing.scoredPickCount).toBe(4);
    expect(standing.picks.map((pick) => [pick.pickId, pick.isCounting, pick.isDropped])).toEqual([
      ['p1', true, false],
      ['p3', true, false],
      ['p2', false, true],
      ['p4', false, true],
    ]);
  });

  it('counts the highest scores when higher is better', () => {
    const field = scores([['a', 'Ace', 30], ['b', 'Bea', 12], ['c', 'Cal', 25]]);

    const standing = buildContestEntryStanding(
      entry([{ id: 'p1', sep: 'a' }, { id: 'p2', sep: 'b' }, { id: 'p3', sep: 'c' }]),
      field,
      best(2),
      'HIGHER_IS_BETTER',
    );

    expect(standing.score).toBe(55);
  });

  it('breaks a tie between two equal golfers by name, so the same golfer counts on every read', () => {
    const field = scores([['z', 'Zed', -4], ['a', 'Abe', -4]]);

    const standing = buildContestEntryStanding(
      entry([{ id: 'p1', sep: 'z' }, { id: 'p2', sep: 'a' }]),
      field,
      best(1),
      'LOWER_IS_BETTER',
    );

    expect(standing.picks.find((pick) => pick.isCounting)?.pickId).toBe('p2');
  });

  it('leaves unscored golfers neither counting nor dropped, after the scored ones by slot then pick time', () => {
    const field = scores([['a', 'Ace', -2], ['b', 'Bea', null], ['c', 'Cal', null], ['d', 'Dee', null]]);

    const standing = buildContestEntryStanding(
      entry([
        { id: 'p-late', sep: 'b', slot: null, minute: 5 },
        { id: 'p-slot2', sep: 'c', slot: 2 },
        { id: 'p-early', sep: 'd', slot: null, minute: 1 },
        { id: 'p-scored', sep: 'a', slot: 9 },
      ]),
      field,
      best(4),
      'LOWER_IS_BETTER',
    );

    expect(standing.picks.map((pick) => pick.pickId)).toEqual(['p-scored', 'p-slot2', 'p-early', 'p-late']);
    expect(standing.picks.filter((pick) => pick.isDropped)).toEqual([]);
    expect(standing.scoredPickCount).toBe(1);
    expect(standing.score).toBe(-2);
  });

  it('has no score and leaves out a pick whose golfer is no longer in the field', () => {
    const standing = buildContestEntryStanding(
      entry([{ id: 'p1', sep: 'gone' }]),
      scores([]),
      best(4),
      'LOWER_IS_BETTER',
    );

    expect(standing).toMatchObject({ score: null, scoredPickCount: 0, picks: [], countingPickLimit: 4 });
  });
});


// #713: a contest of several events ranks its entries by their summed event scores.
describe('contest totals across events', () => {
  const entries = [
    { id: 'entry-a', entryNumber: 1, name: 'Amen Corner' },
    { id: 'entry-b', entryNumber: 1, name: 'Bunker Brigade' },
    { id: 'entry-c', entryNumber: 1, name: 'Cut Line' },
  ];
  const score = (entryId: string, sportEventId: string, value: number | null, scoredPickCount = 4) =>
    ({ entryId, sportEventId, score: value, scoredPickCount });

  it('sums each entry\'s event scores and ranks lowest first for a golf contest, with the scored picks of every event added', () => {
    const totals = rankContestTotals(entries, [
      score('entry-a', 'masters', -6), score('entry-a', 'pga', 2),
      score('entry-b', 'masters', -1), score('entry-b', 'pga', -8),
      score('entry-c', 'masters', 3), score('entry-c', 'pga', 1),
    ], 'LOWER_IS_BETTER', null);

    expect(totals.map((total) => [total.entryId, total.score, total.position, total.scoredPickCount])).toEqual([
      ['entry-b', -9, 1, 8],
      ['entry-a', -4, 2, 8],
      ['entry-c', 4, 3, 8],
    ]);
  });

  it('ranks highest first for a points contest', () => {
    const totals = rankContestTotals(entries.slice(0, 2), [
      score('entry-a', 'race-1', 10), score('entry-a', 'race-2', 5),
      score('entry-b', 'race-1', 4), score('entry-b', 'race-2', 20),
    ], 'HIGHER_IS_BETTER', null);

    expect(totals.map((total) => [total.entryId, total.score, total.position])).toEqual([['entry-b', 24, 1], ['entry-a', 15, 2]]);
  });

  it('counts only the events an entry was scored in, and leaves an entry with no scored event unscored and unranked after the rest', () => {
    const totals = rankContestTotals(entries, [
      score('entry-a', 'masters', -2), score('entry-a', 'pga', null, 0),
      score('entry-b', 'pga', -1),
    ], 'LOWER_IS_BETTER', null);

    expect(totals.map((total) => [total.entryId, total.score, total.position])).toEqual([
      ['entry-a', -2, 1],
      ['entry-b', -1, 2],
      ['entry-c', null, null],
    ]);
  });

  it('shares a position between entries tied on their total, as a single event ranks a tie', () => {
    const totals = rankContestTotals(entries.slice(0, 2), [
      score('entry-a', 'masters', -3), score('entry-a', 'pga', -1),
      score('entry-b', 'masters', -2), score('entry-b', 'pga', -2),
    ], 'LOWER_IS_BETTER', null);

    expect(totals.map((total) => [total.score, total.position, total.displayPosition])).toEqual([[-4, 1, 'T1'], [-4, 1, 'T1']]);
  });

  it('gives a one-event contest\'s total as that event\'s score', () => {
    const [total] = rankContestTotals(entries.slice(0, 1), [score('entry-a', 'masters', -7, 3)], 'LOWER_IS_BETTER', null);

    expect(total).toMatchObject({ entryId: 'entry-a', score: -7, position: 1, scoredPickCount: 3 });
  });

  it('answers a settled contest\'s totals from its frozen standings, in their order, with an unstood entry last', () => {
    const live = rankContestTotals(entries, [
      score('entry-a', 'masters', -10), score('entry-b', 'masters', -1), score('entry-c', 'masters', 0),
    ], 'LOWER_IS_BETTER', null);

    const settled = applySettledContestTotals(live, [
      { contestEntryId: 'entry-b', position: 1, displayPosition: '1', scoredPickCount: 8, score: -9 },
      { contestEntryId: 'entry-a', position: 2, displayPosition: '2', scoredPickCount: 8, score: -4 },
    ]);

    expect(settled.map((total) => [total.entryId, total.score, total.position])).toEqual([
      ['entry-b', -9, 1],
      ['entry-a', -4, 2],
      ['entry-c', 0, 3],
    ]);
  });

  it('orders tied totals by entry number, then name, then id, live and once settled, with an unplaced frozen entry after the placed ones', () => {
    const named = [
      { id: 'd', entryNumber: 2, name: 'Alpha' },
      { id: 'c', entryNumber: 1, name: 'Bravo' },
      { id: 'b', entryNumber: 1, name: 'Alpha' },
      { id: 'a', entryNumber: 1, name: 'Alpha' },
    ];
    const live = rankContestTotals(named, named.map((entry) => score(entry.id, 'masters', -3)), 'LOWER_IS_BETTER', null);
    expect(live.map((total) => total.entryId)).toEqual(['a', 'b', 'c', 'd']);

    const tied = { position: 1, displayPosition: 'T1', countingPickLimit: 1, scoredPickCount: 1, score: -3 };
    const settled = applySettledContestTotals([...live].reverse(), [
      ...['a', 'b', 'c'].map((contestEntryId) => ({ contestEntryId, ...tied })),
      { contestEntryId: 'd', position: null, displayPosition: null, scoredPickCount: 0, score: null },
    ]);
    expect(settled.map((total) => [total.entryId, total.position])).toEqual([['a', 1], ['b', 1], ['c', 1], ['d', null]]);
  });
});
