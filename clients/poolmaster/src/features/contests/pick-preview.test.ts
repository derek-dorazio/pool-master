import { describe, expect, it } from 'vitest';
import type { GamePickPreviewResponse } from '@/lib/api';
import {
  previewRulesFor,
  trialAfter,
} from './pick-preview';
import { awayAtHomeSides } from './test/game-pick-sides';
import { weekSlot } from './test/round-slots';

type PreviewGame = GamePickPreviewResponse['games'][number];
const bills = { sportEventParticipantId: 'sep-bills', participantId: 'p-bills', name: 'Bills', shortName: null, seedNumber: null };
const chiefs = { sportEventParticipantId: 'sep-chiefs', participantId: 'p-chiefs', name: 'Chiefs', shortName: null, seedNumber: null };

function previewGame(matchNumber: number, pick: PreviewGame['pick'] = null): PreviewGame {
  return {
    sportEventRoundMatchId: `match-${matchNumber}`,
    matchNumber,
    roundNumber: 1,
    slot: weekSlot(1),
    isFinal: false,
    kickoff: '2099-09-13T17:00:00.000Z',
    kickoffScheduled: true,
    locksAt: null,
    status: 'SCHEDULED',
    isNeutralSite: false,
    seedGroupId: null,
    seedGroupName: null,
    sides: awayAtHomeSides(bills, chiefs),
    locked: false,
    inSlate: true,
    canPick: true,
    revealed: false,
    pick,
  };
}

function preview(overrides: Partial<GamePickPreviewResponse> = {}): GamePickPreviewResponse {
  return {
    sportEventId: 'event-1',
    contestType: 'PICK_EM',
    ownEntry: true,
    entryMethod: 'GAME_PICKS',
    onePickPerRound: false,
    mode: 'STRAIGHT_UP',
    againstTheSpread: false,
    slate: null,
    pickedCount: 0,
    gameCount: 2,
    confidenceCount: null,
    confidenceValues: [],
    tiebreakerMatchId: 'match-2',
    tiebreakerSeriesFormat: 'SINGLE_GAME',
    bracket: null,
    games: [previewGame(1), previewGame(2)],
    ...overrides,
  };
}

const teamPickOf = (team: typeof bills, confidence?: number | null) => ({
  holder: { kind: 'TEAM' as const, sportEventParticipantId: team.sportEventParticipantId },
  confidence: confidence ?? null,
});

/** A trial pick as the preview answers it: with its team's side, the Bills away on side 1 and the Chiefs home on side 2. */
const previewPickOf = (team: typeof bills, confidence?: number | null) => ({
  ...teamPickOf(team, confidence),
  sideNumber: team === bills ? 1 : 2,
  outcome: null,
  points: null,
  survivorOutcome: null,
});

describe('previewRulesFor', () => {
  const GOLF = { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } } as const;
  const STRAIGHT_UP_PICK_EM = { scoringDefinition: 'CORRECT_PICK', settings: { pointsPerWin: 1, pickBasis: 'STRAIGHT_UP' } } as const;
  const ATS_PICK_EM = { scoringDefinition: 'CORRECT_PICK', settings: { pointsPerWin: 1, pickBasis: 'AGAINST_THE_SPREAD' } } as const;

  it('sends a tiered setup\'s pick rules without its entry limit', () => {
    expect(previewRulesFor({ contestType: 'TIERED', picksPerTier: 2, countedScores: 4, maxEntriesPerSquad: 2 }, GOLF)).toEqual({
      kind: 'roster',
      rules: { contestType: 'TIERED', picksPerTier: 2, countedScores: 4 },
    });
  });

  it('sends a budget setup as a roster preview and pick\'em, bracket and survivor as game previews, with a pick\'em\'s stored pick basis', () => {
    expect(previewRulesFor({ maxEntriesPerSquad: null, contestType: 'BUDGET_PICK', rosterSize: 6, countedScores: 4 }, GOLF)?.kind).toBe('roster');
    expect(previewRulesFor({ maxEntriesPerSquad: null, contestType: 'PICK_EM', mode: 'CONFIDENCE', rankedTopN: null }, ATS_PICK_EM)).toEqual({
      kind: 'games',
      rules: { contestType: 'PICK_EM', mode: 'CONFIDENCE', rankedTopN: null },
      pickBasis: 'AGAINST_THE_SPREAD',
    });
    expect(previewRulesFor({ maxEntriesPerSquad: null, contestType: 'PICK_EM', mode: 'STRAIGHT_UP', rankedTopN: null }, STRAIGHT_UP_PICK_EM)).toMatchObject({ pickBasis: 'STRAIGHT_UP' });
    expect(previewRulesFor({ maxEntriesPerSquad: null, contestType: 'BRACKET' }, { scoringDefinition: 'KNOCKOUT_ROUND_POINTS', settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 } })).toEqual({
      kind: 'games',
      rules: { contestType: 'BRACKET' },
      pickBasis: undefined,
    });
    expect(previewRulesFor({ maxEntriesPerSquad: null, contestType: 'SURVIVOR', lives: 2, reuseTeamsOnceAllUsed: false }, { scoringDefinition: 'CORRECT_PICK' })).toEqual({
      kind: 'games',
      rules: { contestType: 'SURVIVOR', lives: 2, reuseTeamsOnceAllUsed: false },
      pickBasis: undefined,
    });
  });

  it('has no preview for a random draw, squares or a Clutch Card, which have no picks page to draw', () => {
    expect(previewRulesFor({ maxEntriesPerSquad: 1, contestType: 'CLUTCH_CARD', picksPerTier: 1, countedScores: 4 }, { scoringDefinition: 'COMPOSITE_TOTAL', settings: {} })).toBeNull();
    expect(previewRulesFor({ maxEntriesPerSquad: null, contestType: 'RANDOM_DRAW', picksPerEntry: 4, countedScores: 4 }, GOLF)).toBeNull();
    expect(previewRulesFor({ maxEntriesPerSquad: 1, contestType: 'SQUARES', maxSquaresPerEntry: 10 }, GOLF)).toBeNull();
  });
});

describe('trialAfter', () => {
  it('sends the tapped pick as the change on the picks the screen shows, with their confidence values, so one the server dropped stays dropped', () => {
    // Game 2's earlier pick no longer stands: the answer shows it with none.
    const week = preview({ mode: 'CONFIDENCE', games: [previewGame(1, previewPickOf(bills, 2)), previewGame(2)] });
    const change = { sportEventRoundMatchId: 'match-2', holder: { kind: 'TEAM' as const, sportEventParticipantId: 'sep-chiefs' } };

    expect(trialAfter(week, change)).toEqual({
      picks: [{ sportEventRoundMatchId: 'match-1', holder: { kind: 'TEAM', sportEventParticipantId: 'sep-bills' }, confidence: 2 }],
      change,
    });
  });
});
