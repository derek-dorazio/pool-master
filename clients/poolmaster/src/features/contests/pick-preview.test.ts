import { describe, expect, it } from 'vitest';
import { SportEventParticipantStatus } from '@poolmaster/contract';
import type { GamePickPreviewResponse } from '@/lib/api';
import type { SelectionGroup } from './contest-entry-selection';
import {
  nextTrialIds,
  pickPreviewUnavailableReason,
  previewConfidence,
  previewRulesFor,
  previewTeamPick,
  toPreviewWeek,
} from './pick-preview';
import { awayAtHomeSides } from './test/game-pick-sides';
import { weekSlot } from './test/round-slots';

const golfer = { one: 'golfer', many: 'golfers' };

function group(groupId: string, ids: string[], selected: string[], picksFromGroup = 1): SelectionGroup {
  return {
    groupId,
    groupName: groupId,
    groupNumber: 1,
    picksFromGroup,
    selectedParticipantIds: selected,
    participants: ids.map((id) => ({
      sportEventParticipantId: id,
      participantId: `p-${id}`,
      participantName: id,
      status: SportEventParticipantStatus.ACTIVE,
      seedNumber: null,
      isAvailable: true,
      isSelected: selected.includes(id),
    })),
  };
}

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
    pick,
  };
}

function preview(overrides: Partial<GamePickPreviewResponse> = {}): GamePickPreviewResponse {
  return {
    sportEventId: 'event-1',
    contestType: 'PICK_EM',
    mode: 'STRAIGHT_UP',
    againstTheSpread: false,
    slate: null,
    pickedCount: 0,
    gameCount: 2,
    confidenceCount: null,
    confidenceValues: [],
    tiebreakerMatchId: 'match-2',
    games: [previewGame(1), previewGame(2)],
    ...overrides,
  };
}

const teamPickOf = (team: typeof bills, confidence?: number | null) => ({
  sportEventParticipantId: team.sportEventParticipantId,
  confidence: confidence ?? null,
});

/** A trial pick as the preview answers it: with its team's side, the Bills away on side 1 and the Chiefs home on side 2. */
const previewPickOf = (team: typeof bills, confidence?: number | null) => ({
  ...teamPickOf(team, confidence),
  fedSeasonSeatId: null,
  sideNumber: team === bills ? 1 : 2,
});

describe('previewRulesFor', () => {
  const STRAIGHT_UP_PICK_EM = { scoringDefinition: 'CORRECT_PICK', settings: { pointsPerWin: 1, pickBasis: 'STRAIGHT_UP' } } as const;
  const ATS_PICK_EM = { scoringDefinition: 'CORRECT_PICK', settings: { pointsPerWin: 1, pickBasis: 'AGAINST_THE_SPREAD' } } as const;

  it('sends a tiered setup\'s pick rules without its entry limit', () => {
    expect(previewRulesFor({ contestType: 'TIERED', picksPerTier: 2, countedScores: 4, maxEntriesPerSquad: 2 }, null)).toEqual({
      kind: 'roster',
      rules: { contestType: 'TIERED', picksPerTier: 2, countedScores: 4 },
    });
  });

  it('sends a budget setup as a roster preview and pick\'em, bracket and survivor as game previews, with a pick\'em\'s stored pick basis', () => {
    expect(previewRulesFor({ maxEntriesPerSquad: null, contestType: 'BUDGET_PICK', rosterSize: 6, countedScores: 4 }, null)?.kind).toBe('roster');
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

  it('sends no pick basis while the setup has no scoring yet, leaving it to the server', () => {
    expect(previewRulesFor({ maxEntriesPerSquad: null, contestType: 'PICK_EM', mode: 'STRAIGHT_UP', rankedTopN: null }, null)).toEqual({
      kind: 'games',
      rules: { contestType: 'PICK_EM', mode: 'STRAIGHT_UP', rankedTopN: null },
      pickBasis: undefined,
    });
  });

  it('has no preview for a random draw or squares, which have no picks page', () => {
    expect(previewRulesFor({ maxEntriesPerSquad: null, contestType: 'RANDOM_DRAW', picksPerEntry: 4, countedScores: 4 }, null)).toBeNull();
    expect(previewRulesFor({ maxEntriesPerSquad: 1, contestType: 'SQUARES', maxSquaresPerEntry: 10 }, null)).toBeNull();
  });
});

describe('pickPreviewUnavailableReason', () => {
  const ready = { participantCount: 90, pricing: null };
  const reason = (overrides: Partial<Parameters<typeof pickPreviewUnavailableReason>[0]>) => pickPreviewUnavailableReason({
    event: ready,
    participant: golfer,
    rulesError: null,
    contestType: 'TIERED',
    tierCount: 6,
    ...overrides,
  });

  it('lets a setup with a loaded field, readable rules and tiers open the preview', () => {
    expect(reason({})).toBeNull();
  });

  it('turns the preview off for a sweepstakes and squares, saying why', () => {
    expect(reason({ contestType: 'RANDOM_DRAW' })).toContain('sweepstakes');
    expect(reason({ contestType: 'SQUARES' })).toContain('no picks page');
  });

  it('turns the preview off until an event is chosen and the rules read', () => {
    expect(reason({ event: null })).toBe('Choose an event to preview its picks page.');
    expect(reason({ rulesError: 'Picks per tier must be at least 1.' })).toBe('Finish the rules to preview the picks page.');
  });

  it('turns the preview off while the field is not loaded, the tiers are not set, or a budget field is not priced', () => {
    expect(reason({ event: { participantCount: 0, pricing: null } })).toBe('This event\'s golfers aren\'t loaded yet, so there is nothing to pick from.');
    expect(reason({ tierCount: 0 })).toContain('tiers aren\'t set yet');
    expect(reason({ contestType: 'BUDGET_PICK' })).toBe('This event\'s golfers aren\'t priced yet.');
  });
});

describe('toPreviewWeek', () => {
  it('draws a setup\'s week as the commissioner\'s own unscored trial with the tiebreaker as typed', () => {
    const week = toPreviewWeek(preview({ games: [previewGame(1, { ...previewPickOf(bills) }), previewGame(2)] }), 41, null);

    expect(week.ownEntry).toBe(true);
    expect(week.survivor).toBeNull();
    expect(week.tiebreakerValue).toBe(41);
    expect(week.games[0]?.revealed).toBe(false);
    expect(week.games[0]?.pick).toEqual({ ...previewPickOf(bills), outcome: null, points: null, survivorOutcome: null });
    expect(week.games[1]?.pick).toBeNull();
  });
});

describe('trial game picks', () => {
  it('replaces the tapped game\'s pick and keeps the others that stand', () => {
    const week = toPreviewWeek(preview({ games: [previewGame(1, previewPickOf(bills)), previewGame(2, previewPickOf(chiefs))] }), null, null);

    expect(previewTeamPick(week, week.games[0], chiefs)).toEqual([
      { sportEventRoundMatchId: 'match-2', sportEventParticipantId: 'sep-chiefs' },
      { sportEventRoundMatchId: 'match-1', sportEventParticipantId: 'sep-chiefs' },
    ]);
  });

  it('builds on the picks that still stand, so a bracket pick the server dropped stays dropped', () => {
    // Game 2's earlier pick no longer stands: the answer shows it with none.
    const week = toPreviewWeek(preview({ contestType: 'BRACKET', mode: null, games: [previewGame(1, previewPickOf(bills)), previewGame(2)] }), null, null);

    expect(previewTeamPick(week, week.games[0], chiefs)).toEqual([
      { sportEventRoundMatchId: 'match-1', sportEventParticipantId: 'sep-chiefs' },
    ]);
  });

  it('keeps only the one new pick in a survivor week', () => {
    const week = toPreviewWeek(preview({ contestType: 'SURVIVOR', mode: null, games: [previewGame(1, previewPickOf(bills)), previewGame(2)] }), null, null);

    expect(previewTeamPick(week, week.games[1], chiefs)).toEqual([
      { sportEventRoundMatchId: 'match-2', sportEventParticipantId: 'sep-chiefs' },
    ]);
  });

  it('swaps a confidence value with the game that held it', () => {
    const week = toPreviewWeek(preview({
      mode: 'CONFIDENCE',
      games: [previewGame(1, previewPickOf(bills, 2)), previewGame(2, previewPickOf(chiefs, 1))],
    }), null, null);

    expect(previewConfidence(week, week.games[0], 1)).toEqual([
      { sportEventRoundMatchId: 'match-1', ...teamPickOf(bills, 1) },
      { sportEventRoundMatchId: 'match-2', ...teamPickOf(chiefs, 2) },
    ]);
  });
});

describe('nextTrialIds', () => {
  it('adds a tapped golfer and drops a held one, in tap order', () => {
    const tier = group('tier-1', ['a', 'b', 'c'], ['a'], 2);

    expect(nextTrialIds({ contestType: 'TIERED' }, tier, 'b', ['x', 'a'])).toEqual(['x', 'a', 'b']);
    expect(nextTrialIds({ contestType: 'TIERED' }, tier, 'a', ['x', 'a'])).toEqual(['x']);
  });

  it('swaps the newest pick out of a full tier, as an entry\'s tap does', () => {
    const tier = group('tier-1', ['a', 'b', 'c'], ['a', 'b'], 2);

    expect(nextTrialIds({ contestType: 'TIERED' }, tier, 'c', ['b', 'a'])).toEqual(['b', 'c']);
  });

  it('takes no one new onto a full budget roster', () => {
    const field = group('field', ['a', 'b', 'c'], ['a', 'b'], 2);

    expect(nextTrialIds({ contestType: 'BUDGET_PICK' }, field, 'c', ['a', 'b'])).toEqual(['a', 'b']);
  });
});
