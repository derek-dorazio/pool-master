/**
 * #1612 — a pick preview's request takes each golfer, and each game, once: a repeated trial pick
 * is refused before it reaches the room.
 */
import { expect } from '@jest/globals';
import { GamePickBasis, PickEmMode, ContestType } from '@poolmaster/shared/domain';
import { GamePickPreviewRequestSchema, RosterPickPreviewRequestSchema } from '@poolmaster/shared/dto';

const EVENT = '00000000-0000-4000-8000-000000000001';
const ROW = '00000000-0000-4000-8000-000000000002';
const OTHER_ROW = '00000000-0000-4000-8000-000000000003';
const TIERED = { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 1 };
const pick = (team: string) => ({ sportEventRoundMatchId: ROW, holder: { kind: 'TEAM', sportEventParticipantId: team } });

describe('RosterPickPreviewRequestSchema', () => {
  it('takes distinct golfers and refuses the same golfer twice', () => {
    expect(RosterPickPreviewRequestSchema.safeParse({ sportEventId: EVENT, rules: TIERED, sportEventParticipantIds: [ROW, OTHER_ROW] }).success).toBe(true);
    expect(RosterPickPreviewRequestSchema.safeParse({ sportEventId: EVENT, rules: TIERED, sportEventParticipantIds: [ROW, ROW] }).success).toBe(false);
  });
});

describe('GamePickPreviewRequestSchema', () => {
  const rules = { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null };

  it('takes one pick a game and refuses two on the same game', () => {
    expect(GamePickPreviewRequestSchema.safeParse({ sportEventId: EVENT, rules, picks: [pick(OTHER_ROW)] }).success).toBe(true);
    expect(GamePickPreviewRequestSchema.safeParse({ sportEventId: EVENT, rules, picks: [pick(OTHER_ROW), pick(OTHER_ROW)] }).success).toBe(false);
  });

  it('takes a pick\'em setup\'s pick basis against the spread, and refuses it for a bracket or survivor setup, whose picks are straight up', () => {
    expect(GamePickPreviewRequestSchema.safeParse({ sportEventId: EVENT, rules, picks: [], pickBasis: GamePickBasis.AGAINST_THE_SPREAD }).success).toBe(true);
    expect(GamePickPreviewRequestSchema.safeParse({ sportEventId: EVENT, rules: { contestType: ContestType.BRACKET }, picks: [], pickBasis: GamePickBasis.STRAIGHT_UP }).success).toBe(true);
    expect(GamePickPreviewRequestSchema.safeParse({ sportEventId: EVENT, rules: { contestType: ContestType.BRACKET }, picks: [], pickBasis: GamePickBasis.AGAINST_THE_SPREAD }).success).toBe(false);
    expect(GamePickPreviewRequestSchema.safeParse({ sportEventId: EVENT, rules: { contestType: ContestType.SURVIVOR }, picks: [], pickBasis: GamePickBasis.AGAINST_THE_SPREAD }).success).toBe(false);
  });
});
