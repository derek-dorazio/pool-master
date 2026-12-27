import { RosterPickPool } from '@poolmaster/shared/db';
import {
  PARTICIPANT_SCORING_DEFINITIONS,
  ScoringFamily,
  ContestType,
  RosterPickResult,
  type ContestRules,
  type ContestScoring,
  type SettledRosterPick,
} from '@poolmaster/shared/domain';
import {
  settledContestEntryStandings,
  applySettledContestTotals,
  oneSlotPlaces,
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
import { buildCoveredSlot } from '../../factories';
import { TEST_SCORING } from '../../support/scoring-fixtures';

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
  const configuration = (scoring: ContestScoring) => ({
    rules: null,
    coverage: { slotDefinitionIds: ['def-tournament'] },
    tiebreaker: null,
    scoring,
    rosterPickPool: RosterPickPool.EVENT_FIELD,
  });

  it('reads the definition and its settings off the configuration\'s scoring', () => {
    expect(resolveContestScoringDefinition(configuration({ scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } }))).toEqual({
      ok: true,
      id: 'STROKES_TO_PAR_TOTAL',
      definition: PARTICIPANT_SCORING_DEFINITIONS.STROKES_TO_PAR_TOTAL,
      coverage: { slotDefinitionIds: ['def-tournament'] },
      scoring: { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } },
      rosterPickPool: RosterPickPool.EVENT_FIELD,
    });
  });

  // #246: there is no golf fallback; a contest with nothing to score by is a defect to surface.
  it('reports a missing configuration as CONFIGURATION_MISSING rather than assuming golf', () => {
    expect(resolveContestScoringDefinition(null)).toEqual({ ok: false, reason: 'CONFIGURATION_MISSING' });
  });

  it('refuses to rank a contest scored by correct picks or squares period wins by participant, as NOT_PARTICIPANT_SCORED', () => {
    expect(resolveContestScoringDefinition(configuration({ scoringDefinition: 'CORRECT_PICK', settings: null }))).toEqual({ ok: false, reason: 'NOT_PARTICIPANT_SCORED' });
    expect(resolveContestScoringDefinition(configuration({ scoringDefinition: 'SQUARES_PERIOD_WIN' }))).toEqual({ ok: false, reason: 'NOT_PARTICIPANT_SCORED' });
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

// #246, #4052 — a settled event reads what settlement saved, whatever the live scores now say.
describe('settled contest standings', () => {
  const PICKED_AT = new Date('2026-04-01T00:00:00.000Z');
  const submitted = (id: string, entryNumber: number, golfers: readonly string[], name = `Entry ${entryNumber}`) => ({
    id, name, entryNumber, squadId: `squad-${entryNumber}`, squad: { name: `Squad ${entryNumber}` }, tiebreakerValue: null,
    picks: golfers.map((golfer) => ({ id: `${id}-${golfer}`, sportEventParticipantId: golfer, pickedAt: PICKED_AT })),
  });
  /** How each golfer stands on the live scores: a correction after settlement made Scheffler last. */
  const golfer = (sportEventParticipantId: string, score: number | null): ParticipantScore => ({ sportEventParticipantId, name: sportEventParticipantId, score } as ParticipantScore);
  const LIVE = [golfer('scheffler', 9), golfer('mcilroy', -7), golfer('rahm', -8), golfer('fitz', null)];
  const settledPick = (pickId: string, settled: SettledRosterPick) => ({ pickId, contestSeasonSlotId: 'masters', ...settled });
  const settledRows = (over: Partial<Parameters<typeof settledContestEntryStandings>[0]>) => settledContestEntryStandings({
    submitted: [], standings: [], settledPicks: [], scores: LIVE, direction: 'LOWER_IS_BETTER', ...over,
  });

  it('takes each entry\'s place, total and scored pick count from its standing, ordered by the frozen place, unranked last', () => {
    const rows = settledRows({
      submitted: [submitted('entry-c', 3, []), submitted('entry-b', 2, []), submitted('entry-a', 1, [])],
      standings: [
        { contestEntryId: 'entry-c', position: null, displayPosition: null, scoredPickCount: 0, score: null },
        { contestEntryId: 'entry-b', position: 2, displayPosition: '2', scoredPickCount: 5, score: -7 },
        { contestEntryId: 'entry-a', position: 1, displayPosition: '1', scoredPickCount: 6, score: -9 },
      ],
    });

    expect(rows.map((row) => [row.entryId, row.position, row.displayPosition, row.score, row.scoredPickCount])).toEqual([
      ['entry-a', 1, '1', -9, 6],
      ['entry-b', 2, '2', -7, 5],
      ['entry-c', null, null, null, 0],
    ]);
  });

  it('shows each pick counting, dropped or unscored at the value it settled with, best first, though the live scores now say otherwise', () => {
    const [row] = settledRows({
      submitted: [submitted('entry-a', 1, ['scheffler', 'mcilroy', 'rahm', 'fitz'])],
      standings: [{ contestEntryId: 'entry-a', position: 1, displayPosition: '1', scoredPickCount: 3, score: -15 }],
      settledPicks: [
        settledPick('entry-a-scheffler', { result: RosterPickResult.COUNTED, scoredValue: -10 }),
        settledPick('entry-a-mcilroy', { result: RosterPickResult.COUNTED, scoredValue: -5 }),
        settledPick('entry-a-rahm', { result: RosterPickResult.DROPPED, scoredValue: 2 }),
        settledPick('entry-a-fitz', { result: RosterPickResult.NOT_SCORED, scoredValue: null }),
      ],
    });

    expect(row.picks.map((pick) => [pick.sportEventParticipantId, pick.participant.score, pick.isCounting, pick.isDropped])).toEqual([
      ['scheffler', -10, true, false],
      ['mcilroy', -5, true, false],
      ['rahm', 2, false, true],
      ['fitz', null, false, false],
    ]);
  });

  it('leaves out a pick whose participant is not in the event\'s field, and refuses a pick in the field with no saved result rather than showing its live score', () => {
    const one = {
      submitted: [submitted('entry-a', 1, ['scheffler', 'elsewhere'])],
      standings: [{ contestEntryId: 'entry-a', position: 1, displayPosition: '1', scoredPickCount: 1, score: -10 }],
    };

    const [row] = settledRows({ ...one, settledPicks: [settledPick('entry-a-scheffler', { result: RosterPickResult.COUNTED, scoredValue: -10 })] });
    expect(row.picks.map((pick) => pick.sportEventParticipantId)).toEqual(['scheffler']);
    expect(() => settledRows(one)).toThrow('Pick entry-a-scheffler of settled entry entry-a has no saved result.');
  });

  it('leaves out a standing whose entry is no longer among the submitted ones', () => {
    const place = (contestEntryId: string, position: number) => ({ contestEntryId, position, displayPosition: String(position), scoredPickCount: 0, score: 0 });

    const rows = settledRows({ submitted: [submitted('entry-a', 1, [])], standings: [place('entry-a', 1), place('entry-gone', 2)], settledPicks: [] });

    expect(rows.map((row) => row.entryId)).toEqual(['entry-a']);
  });

  it('leaves out an entry that settled with no standing, having none to show', () => {
    expect(settledRows({
      submitted: [submitted('late', 1, []), submitted('entry-a', 2, [])],
      standings: [{ contestEntryId: 'entry-a', position: 1, displayPosition: '1', scoredPickCount: 2, score: -3 }],
    }).map((row) => row.entryId)).toEqual(['entry-a']);
  });

  it('refuses to show a settled entry\'s pick that no result was saved for, rather than work one out', () => {
    expect(() => settledRows({
      submitted: [submitted('entry-a', 1, ['rahm'])],
      standings: [{ contestEntryId: 'entry-a', position: 1, displayPosition: '1', scoredPickCount: 1, score: -8 }],
    })).toThrow('has no saved result');
  });

  it('orders entries sharing a frozen place by entry number, then name, then id', () => {
    const tied = { position: 1, displayPosition: 'T1', scoredPickCount: 1, score: 5 };
    const rows = settledRows({
      submitted: [submitted('d', 2, [], 'Alpha'), submitted('c', 1, [], 'Bravo'), submitted('b', 1, [], 'Alpha'), submitted('a', 1, [], 'Alpha')],
      standings: ['d', 'c', 'b', 'a'].map((contestEntryId) => ({ contestEntryId, ...tied })),
    });

    expect(rows.map((row) => row.entryId)).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('contest counting rule', () => {
  const config = (rules: ContestRules | null) => ({
    rules,
    coverage: { slotDefinitionIds: ['def-tournament'] },
    tiebreaker: null,
    scoring: TEST_SCORING,
    rosterPickPool: RosterPickPool.EVENT_FIELD,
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
    expect(hasUpsetBonus({ scoringDefinition: 'KNOCKOUT_ROUND_POINTS', settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 1 } })).toBe(true);
  });

  it('is false for a knockout contest with the bonus off', () => {
    expect(hasUpsetBonus({ scoringDefinition: 'KNOCKOUT_ROUND_POINTS', settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 } })).toBe(false);
  });

  it('is false for every other scoring definition, which has no upset bonus', () => {
    expect(hasUpsetBonus({ scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } })).toBe(false);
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
    expect(resolveLineupSize({ contestType: ContestType.PICK_EM, mode: 'STRAIGHT_UP', rankedTopN: null }, [])).toBeNull();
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

  it('leaves unscored golfers neither counting nor dropped, after the scored ones by pick time, whatever their roster slot', () => {
    const field = scores([['a', 'Ace', -2], ['b', 'Bea', null], ['c', 'Cal', null], ['d', 'Dee', null]]);

    const standing = buildContestEntryStanding(
      entry([
        { id: 'p-late', sep: 'b', slot: 1, minute: 5 },
        { id: 'p-first', sep: 'c', slot: 2 },
        { id: 'p-early', sep: 'd', slot: null, minute: 1 },
        { id: 'p-scored', sep: 'a', slot: 9, minute: 9 },
      ]),
      field,
      best(4),
      'LOWER_IS_BETTER',
    );

    expect(standing.picks.map((pick) => pick.pickId)).toEqual(['p-scored', 'p-first', 'p-early', 'p-late']);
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

    expect(standing).toMatchObject({ score: null, scoredPickCount: 0, picks: [] });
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

  it('leaves an entry unscored whose every event came back with no score', () => {
    const totals = rankContestTotals(entries.slice(0, 2), [score('entry-a', 'masters', null, 0), score('entry-a', 'pga', null, 0), score('entry-b', 'pga', -1)], 'LOWER_IS_BETTER', null);

    expect(totals.map((total) => [total.entryId, total.score, total.position])).toEqual([['entry-b', -1, 1], ['entry-a', null, null]]);
  });

  it('breaks a tied total by the place each entry took in the contest\'s one event, an entry with no place after the placed ones', () => {
    const places = new Map<string, number | null>([['entry-c', 1], ['entry-b', 2]]);
    const totals = rankContestTotals(entries, entries.map((entry) => score(entry.id, 'masters', -3)), 'LOWER_IS_BETTER', places);

    expect(totals.map((total) => [total.entryId, total.position, total.displayPosition])).toEqual([['entry-c', 1, '1'], ['entry-b', 2, '2'], ['entry-a', 3, '3']]);
  });

  it('takes the places of a contest\'s one covered slot, and none for a contest covering several', () => {
    const places = [{ entryId: 'entry-a', position: 2 }, { entryId: 'entry-b', position: null }];
    const slot = buildCoveredSlot();

    expect(oneSlotPlaces({ coveredSlots: [slot] }, places)).toEqual(new Map([['entry-a', 2], ['entry-b', null]]));
    expect(oneSlotPlaces({ coveredSlots: [slot, slot] }, places)).toBeNull();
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

  it('puts a settled entry frozen with no place ahead of an entry with no frozen standing, whatever their entry numbers', () => {
    const live = rankContestTotals(entries.slice(0, 2), [score('entry-a', 'masters', -1), score('entry-b', 'masters', -2)], 'LOWER_IS_BETTER', null);
    const settled = applySettledContestTotals(live, [{ contestEntryId: 'entry-b', position: null, displayPosition: null, scoredPickCount: 0, score: null }]);

    expect(settled.map((total) => total.entryId)).toEqual(['entry-b', 'entry-a']);
  });
});
