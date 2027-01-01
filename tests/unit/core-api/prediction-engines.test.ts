/**
 * The prediction engines: pick'em (#716) — which confidence values one pick may carry, and what
 * stops a week of picks being submitted, in a straight-up and a confidence pool — and bracket
 * (#721), whose later games offer the entry's own picked winners. Whether a guess is owed is the contest's tiebreaker, checked by the prediction service.
 */
import { expect } from '@jest/globals';
import { PickEmMode, PickOutcome, ContestType, SlotKind, type ContestScoringSettings } from '@poolmaster/shared/domain';
import { PickWindow } from '../../../packages/core-api/src/modules/contests/entry-window';
import { bracketPredictionEngine } from '../../../packages/core-api/src/modules/selections/prediction-engines/bracket';
import { pickEmPredictionEngine } from '../../../packages/core-api/src/modules/selections/prediction-engines/pick-em';
import { PredictionIssueKind } from '../../../packages/core-api/src/modules/selections/prediction-engines/prediction-engine';
import { getPredictionEngine } from '../../../packages/core-api/src/modules/selections/prediction-engines/registry';
import { expectDefined } from '../../support/expect-defined';
import { homeAndAwayOf, MatchSide } from '../../support/match-sides';
import { EIGHT_SEEDS, NONE_WITHDRAWN, bracketPick, eightTeamBracket, withResults } from '../../support/bracket-fixtures';
import { CORRECT_PICK_SCORING, PICK_EM_SCORING } from '../../support/scoring-fixtures';

const STRAIGHT_UP = { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null };
const CONFIDENCE = { contestType: ContestType.PICK_EM, mode: PickEmMode.CONFIDENCE, rankedTopN: null };
const GAMES = ['game-1', 'game-2', 'game-3'];

function picks(...confidences: Array<number | null>) {
  return confidences.map((confidence, index) => ({ sportEventRoundMatchId: `game-${index + 1}`, sportEventParticipantId: `home-${index + 1}`, fedSeasonSeatId: null, confidence }));
}

describe('pick\'em engine — registry and pick window', () => {
  it('serves PICK_EM from the prediction registry, locking each pick at its own game\'s kickoff', () => {
    expect(getPredictionEngine(ContestType.PICK_EM)).toBe(pickEmPredictionEngine);
    expect(pickEmPredictionEngine.pickWindow).toBe(PickWindow.UNTIL_MATCH_START);
  });
});

describe('pick\'em engine — acceptsConfidence', () => {
  it('accepts a pick with no confidence value in either mode', () => {
    expect(pickEmPredictionEngine.acceptsConfidence({ configuration: STRAIGHT_UP, confidence: null, confidenceCount: 3 })).toBe(true);
    expect(pickEmPredictionEngine.acceptsConfidence({ configuration: CONFIDENCE, confidence: null, confidenceCount: 3 })).toBe(true);
  });

  it('accepts a confidence value from 1 to the week\'s game count in a confidence pool', () => {
    expect(pickEmPredictionEngine.acceptsConfidence({ configuration: CONFIDENCE, confidence: 1, confidenceCount: 3 })).toBe(true);
    expect(pickEmPredictionEngine.acceptsConfidence({ configuration: CONFIDENCE, confidence: 3, confidenceCount: 3 })).toBe(true);
  });

  it.each([0, 4, -1, 1.5])('refuses confidence %p in a confidence pool of three games', (confidence) => {
    expect(pickEmPredictionEngine.acceptsConfidence({ configuration: CONFIDENCE, confidence, confidenceCount: 3 })).toBe(false);
  });

  it('refuses any confidence value in a straight-up pool', () => {
    expect(pickEmPredictionEngine.acceptsConfidence({ configuration: STRAIGHT_UP, confidence: 1, confidenceCount: 3 })).toBe(false);
  });

  it('refuses a confidence value when the contest has no pick\'em rules stored', () => {
    expect(pickEmPredictionEngine.acceptsConfidence({ configuration: undefined, confidence: 1, confidenceCount: 3 })).toBe(false);
  });
});

describe('pick\'em engine — confidenceValues', () => {
  it('offers a confidence week 1 to its count, largest first, leaving out the values voided picks keep, and a straight-up week none', () => {
    expect(pickEmPredictionEngine.confidenceValues({ configuration: CONFIDENCE, confidenceCount: 3, heldConfidences: [] })).toEqual([3, 2, 1]);
    expect(pickEmPredictionEngine.confidenceValues({ configuration: CONFIDENCE, confidenceCount: 3, heldConfidences: [2] })).toEqual([3, 1]);
    expect(pickEmPredictionEngine.confidenceValues({ configuration: STRAIGHT_UP, confidenceCount: 3, heldConfidences: [] })).toEqual([]);
  });
});

describe('pick\'em engine — findWeekIssues', () => {
  /** A week of three games with none unplayed: values run 1 to 3, none held. */
  const COUNTED = { confidenceCount: 3, heldConfidences: [] };

  it('finds nothing in a straight-up week with every game picked and no values', () => {
    expect(pickEmPredictionEngine.findWeekIssues({
      configuration: STRAIGHT_UP, gameMatchIds: GAMES, ...COUNTED, predictions: picks(null, null, null),
    })).toEqual([]);
  });

  it('finds nothing in a confidence week whose values are 1 to the game count, each once', () => {
    expect(pickEmPredictionEngine.findWeekIssues({
      configuration: CONFIDENCE, gameMatchIds: GAMES, ...COUNTED, predictions: picks(2, 3, 1),
    })).toEqual([]);
  });

  it('reports an incomplete week with how many of its games are picked', () => {
    expect(pickEmPredictionEngine.findWeekIssues({
      configuration: STRAIGHT_UP, gameMatchIds: GAMES, ...COUNTED, predictions: picks(null, null),
    })).toEqual([{ kind: PredictionIssueKind.WEEK_INCOMPLETE, pickedCount: 2, gameCount: 3 }]);
  });

  it('does not count a pick on a game outside the week toward completing it', () => {
    expect(pickEmPredictionEngine.findWeekIssues({
      configuration: STRAIGHT_UP,
      gameMatchIds: GAMES,
      ...COUNTED,
      predictions: [...picks(null, null), { sportEventRoundMatchId: 'cancelled-game', sportEventParticipantId: 'home-9', fedSeasonSeatId: null, confidence: null }],
    })).toEqual([{ kind: PredictionIssueKind.WEEK_INCOMPLETE, pickedCount: 2, gameCount: 3 }]);
  });

  it('reports a missing confidence value when a confidence pick has none, though another value is also used twice', () => {
    expect(pickEmPredictionEngine.findWeekIssues({
      configuration: CONFIDENCE, gameMatchIds: GAMES, ...COUNTED, predictions: picks(1, null, 1),
    })).toEqual([{ kind: PredictionIssueKind.CONFIDENCE_MISSING }]);
  });

  it('reports invalid confidence when a value is above the game count', () => {
    expect(pickEmPredictionEngine.findWeekIssues({
      configuration: CONFIDENCE, gameMatchIds: GAMES, ...COUNTED, predictions: picks(1, 2, 4),
    })).toEqual([{ kind: PredictionIssueKind.CONFIDENCE_INVALID }]);
  });

  it('reports invalid confidence when a value is used twice', () => {
    expect(pickEmPredictionEngine.findWeekIssues({
      configuration: CONFIDENCE, gameMatchIds: GAMES, ...COUNTED, predictions: picks(1, 3, 3),
    })).toEqual([{ kind: PredictionIssueKind.CONFIDENCE_INVALID }]);
  });

  it('reports invalid confidence when a straight-up pick carries a value', () => {
    expect(pickEmPredictionEngine.findWeekIssues({
      configuration: STRAIGHT_UP, gameMatchIds: GAMES, ...COUNTED, predictions: picks(null, 2, null),
    })).toEqual([{ kind: PredictionIssueKind.CONFIDENCE_INVALID }]);
  });

  it('finds nothing in a week whose unplayed game keeps its value: the others hold 1 to 4 less that value, each once', () => {
    expect(pickEmPredictionEngine.findWeekIssues({
      configuration: CONFIDENCE, gameMatchIds: GAMES, confidenceCount: 4, heldConfidences: [2], predictions: picks(4, 3, 1),
    })).toEqual([]);
  });

  it('reports invalid confidence when a pick takes the value an unplayed game\'s pick keeps', () => {
    expect(pickEmPredictionEngine.findWeekIssues({
      configuration: CONFIDENCE, gameMatchIds: GAMES, confidenceCount: 4, heldConfidences: [2], predictions: picks(4, 2, 1),
    })).toEqual([{ kind: PredictionIssueKind.CONFIDENCE_INVALID }]);
  });

  it('reports both an incomplete week and a repeated value together', () => {
    expect(pickEmPredictionEngine.findWeekIssues({
      configuration: CONFIDENCE, gameMatchIds: GAMES, ...COUNTED, predictions: picks(2, 2),
    })).toEqual([
      { kind: PredictionIssueKind.WEEK_INCOMPLETE, pickedCount: 2, gameCount: 3 },
      { kind: PredictionIssueKind.CONFIDENCE_INVALID },
    ]);
  });
});

describe('pick\'em engine — resolvePicks, scorePicks and the tiebreaker', () => {
  const games = eightTeamBracket().filter((game) => game.roundNumber === 1);

  it('offers each game its own two teams and keeps only the picks naming one of them', () => {
    const resolved = pickEmPredictionEngine.resolvePicks({
      games,
      predictions: [{ ...bracketPick(1, 'T8'), confidence: null }, { ...bracketPick(2, 'T1'), confidence: null }],
      seedOf: EIGHT_SEEDS,
      withdrawn: NONE_WITHDRAWN, fedSeats: [], reseedByes: [],
    });

    expect(homeAndAwayOf(resolved.sides.get('m1'))).toEqual({ home: 'T1', away: 'T8' });
    expect(resolved.kept.map((each) => each.sportEventRoundMatchId)).toEqual(['m1']);
    expect(resolved.stranded.map((each) => each.sportEventRoundMatchId)).toEqual(['m2']);
  });

  it('scores a week by its pool\'s mode and pick\'em settings, and cannot score one whose rules are not pick\'em rules', () => {
    expect(pickEmPredictionEngine.scorePicks({ configuration: STRAIGHT_UP, games, predictions: [], seedOf: EIGHT_SEEDS, withdrawn: NONE_WITHDRAWN, fedSeats: [], scoring: PICK_EM_SCORING, spreadResults: new Map() }))
      .toMatchObject({ points: 0, maxPossiblePoints: 0 });
    expect(pickEmPredictionEngine.scorePicks({ configuration: undefined, games, predictions: [], seedOf: EIGHT_SEEDS, withdrawn: NONE_WITHDRAWN, fedSeats: [], scoring: PICK_EM_SCORING, spreadResults: new Map() })).toBeNull();
  });

  it('refuses to score pick\'em rules whose scoring has no pick\'em settings, rather than scoring nothing', () => {
    expect(() => pickEmPredictionEngine.scorePicks({ configuration: STRAIGHT_UP, games, predictions: [], seedOf: EIGHT_SEEDS, withdrawn: NONE_WITHDRAWN, fedSeats: [], scoring: null, spreadResults: new Map() }))
      .toThrow('with no pick\'em settings');
    expect(() => pickEmPredictionEngine.scorePicks({ configuration: STRAIGHT_UP, games, predictions: [], seedOf: EIGHT_SEEDS, withdrawn: NONE_WITHDRAWN, fedSeats: [], scoring: CORRECT_PICK_SCORING, spreadResults: new Map() }))
      .toThrow('scores by CORRECT_PICK with no pick\'em settings');
  });

  it('takes the game its slot names as the tiebreaker game, not the week\'s last kickoff', () => {
    const [first, second] = games;
    const slot = { ...expectDefined(first).slot, tiebreakerMatchId: expectDefined(second).id };
    const late = { ...expectDefined(first), slot, scheduledDate: new Date('2026-09-14T00:15:00.000Z') };
    const named = { ...expectDefined(second), slot, scheduledDate: new Date('2026-09-13T17:00:00.000Z') };
    expect(pickEmPredictionEngine.tiebreakerGame({ games: [late, named] })?.id).toBe(named.id);
  });

  it('has no tiebreaker game while its slot names none', () => {
    expect(pickEmPredictionEngine.tiebreakerGame({ games: games.map((game) => ({ ...game, slot: { ...game.slot, tiebreakerMatchId: null } })) })).toBeNull();
  });
});

describe('bracket engine', () => {
  const KNOCKOUT: ContestScoringSettings = {
    scoringDefinition: 'KNOCKOUT_ROUND_POINTS',
    settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 },
  };
  const GAME_IDS = eightTeamBracket().map((game) => game.id);
  const fullBracket = [
    bracketPick(1, 'T1'), bracketPick(2, 'T4'), bracketPick(3, 'T2'), bracketPick(4, 'T3'),
    bracketPick(5, 'T1'), bracketPick(6, 'T2'), bracketPick(7, 'T1'),
  ].map((each) => ({ ...each, confidence: null }));

  it('serves BRACKET from the registry, locking every pick at the event\'s start, with the final as its tiebreaker game', () => {
    expect(getPredictionEngine(ContestType.BRACKET)).toBe(bracketPredictionEngine);
    expect(bracketPredictionEngine.pickWindow).toBe(PickWindow.UNTIL_EVENT_START);
  });

  it('takes the game the FINAL slot names as its tiebreaker game, and none while it names none', () => {
    const bracket = eightTeamBracket().map((game) => ({ ...game, slot: { ...game.slot, tiebreakerMatchId: null } }));
    expect(bracketPredictionEngine.tiebreakerGame({ games: bracket })).toBeNull();
    const final = expectDefined(bracket.find((game) => game.slot.slotKind === SlotKind.FINAL));
    const named = bracket.map((game) => (game.slot.slotKind === SlotKind.FINAL ? { ...game, slot: { ...game.slot, tiebreakerMatchId: final.id } } : game));
    expect(bracketPredictionEngine.tiebreakerGame({ games: named })?.id).toBe(final.id);
  });

  it('never takes an earlier slot\'s tiebreaker game as the bracket\'s', () => {
    const bracket = eightTeamBracket().map((game) => ({ ...game, slot: { ...game.slot, tiebreakerMatchId: null } }));
    const semi = expectDefined(bracket.find((game) => game.slot.slotKind === SlotKind.SEMIFINAL));
    const named = bracket.map((game) => (game.slot.seasonSlotId === semi.slot.seasonSlotId ? { ...game, slot: { ...game.slot, tiebreakerMatchId: semi.id } } : game));
    expect(bracketPredictionEngine.tiebreakerGame({ games: named })).toBeNull();
  });

  it('accepts a pick only without a confidence value', () => {
    expect(bracketPredictionEngine.acceptsConfidence({ configuration: undefined, confidence: null, confidenceCount: 7 })).toBe(true);
    expect(bracketPredictionEngine.acceptsConfidence({ configuration: undefined, confidence: 1, confidenceCount: 7 })).toBe(false);
  });

  it('offers a later game the entry\'s picked winners and strands a pick that no longer follows from them', () => {
    const resolved = bracketPredictionEngine.resolvePicks({
      games: eightTeamBracket(),
      predictions: fullBracket.map((each) => (each.sportEventRoundMatchId === 'm1' ? { ...each, sportEventParticipantId: 'T8' } : each)),
      seedOf: EIGHT_SEEDS,
      withdrawn: NONE_WITHDRAWN, fedSeats: [], reseedByes: [],
    });

    expect(homeAndAwayOf(resolved.sides.get('m5'))).toEqual({ home: 'T8', away: 'T4' });
    expect(resolved.stranded.map((each) => each.sportEventRoundMatchId)).toEqual(['m5', 'm7']);
  });

  it('scores the picks with the contest\'s knockout round values', () => {
    const played = withResults(eightTeamBracket(), new Map([[1, { winner: MatchSide.HOME }], [2, { winner: MatchSide.AWAY }]]));
    const score = expectDefined(bracketPredictionEngine.scorePicks({ configuration: undefined, games: played, predictions: fullBracket, seedOf: EIGHT_SEEDS, withdrawn: NONE_WITHDRAWN, fedSeats: [], scoring: KNOCKOUT, spreadResults: new Map() }));

    expect(score.picks.get('m1')).toEqual({ outcome: PickOutcome.CORRECT, points: 1 });
    expect(score.picks.get('m2')).toEqual({ outcome: PickOutcome.BUSTED, points: 0 });
    expect(score.points).toBe(1);
    expect(score.maxPossiblePoints).toBe(1 + 1 + 1 + 2 + 2 + 4);
  });

  it('scores nothing when the contest has no knockout round-points scoring', () => {
    expect(bracketPredictionEngine.scorePicks({ configuration: undefined, games: eightTeamBracket(), predictions: fullBracket, seedOf: EIGHT_SEEDS, withdrawn: NONE_WITHDRAWN, fedSeats: [], scoring: null, spreadResults: new Map() })).toBeNull();
    expect(bracketPredictionEngine.scorePicks({
      configuration: undefined,
      games: eightTeamBracket(),
      predictions: fullBracket,
      seedOf: EIGHT_SEEDS,
      withdrawn: NONE_WITHDRAWN, fedSeats: [],
      scoring: { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } },
      spreadResults: new Map(),
    })).toBeNull();
  });

  it('finds nothing in a bracket with every game picked', () => {
    expect(bracketPredictionEngine.findWeekIssues({ configuration: undefined, gameMatchIds: GAME_IDS, confidenceCount: 0, heldConfidences: [], predictions: fullBracket })).toEqual([]);
  });

  it('reports a bracket with a game unpicked as incomplete, leaving the tiebreaker to the contest\'s own check', () => {
    expect(bracketPredictionEngine.findWeekIssues({
      configuration: undefined, gameMatchIds: GAME_IDS, confidenceCount: 0, heldConfidences: [], predictions: fullBracket.slice(0, 6),
    })).toEqual([
      { kind: PredictionIssueKind.WEEK_INCOMPLETE, pickedCount: 6, gameCount: 7 },
    ]);
  });
});

describe('picks in each engine name a team (#2016)', () => {
  const games = eightTeamBracket().filter((game) => game.roundNumber === 1);
  const team = (matchNumber: number, row: string) => ({ ...bracketPick(matchNumber, row), confidence: null });

  it('keeps a pick\'em pick on a game of the week and strands one on a game the week does not have', () => {
    const resolved = pickEmPredictionEngine.resolvePicks({ games, predictions: [team(1, 'T1'), team(2, 'T4'), team(99, 'T1')], seedOf: EIGHT_SEEDS, withdrawn: NONE_WITHDRAWN, fedSeats: [], reseedByes: [] });

    expect(resolved.kept.map((each) => each.sportEventRoundMatchId)).toEqual(['m1', 'm2']);
    expect(resolved.stranded.map((each) => each.sportEventRoundMatchId)).toEqual(['m99']);
  });
});

describe('the order each engine lists a week\'s games in (#3140)', () => {
  const at = (iso: string, roundNumber: number, matchNumber: number) => ({ kickoff: new Date(iso), match: { roundNumber, matchNumber } });
  const SUNDAY_LATE = at('2027-09-12T20:25:00.000Z', 1, 1);
  const SUNDAY_EARLY = at('2027-09-12T17:00:00.000Z', 1, 3);
  const SUNDAY_EARLY_TOO = at('2027-09-12T17:00:00.000Z', 1, 2);
  const placeOf = (game: { match: { roundNumber: number; matchNumber: number } }) => `${String(game.match.roundNumber)}-${String(game.match.matchNumber)}`;

  it('lists a pick\'em or survivor week by kickoff, games kicking off together by round then match', () => {
    for (const contestType of [ContestType.PICK_EM, ContestType.SURVIVOR] as const) {
      expect([SUNDAY_LATE, SUNDAY_EARLY, SUNDAY_EARLY_TOO].sort(getPredictionEngine(contestType).compareGames).map(placeOf)).toEqual(['1-2', '1-3', '1-1']);
    }
  });

  it('lists a bracket by round then match, whatever the kickoffs', () => {
    const final = at('2027-04-05T01:00:00.000Z', 2, 1);
    expect([final, SUNDAY_LATE, SUNDAY_EARLY, SUNDAY_EARLY_TOO].sort(bracketPredictionEngine.compareGames).map(placeOf)).toEqual(['1-1', '1-2', '1-3', '2-1']);
  });
});
