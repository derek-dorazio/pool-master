/**
 * A save request's picks as the prediction service reads them: each names the team it says wins
 * (there are no tie picks, #2016).
 */
import { PickHolderKind } from '@poolmaster/shared/domain';
import { expect } from '@jest/globals';
import { toGamePickChange, toTrialGamePicks } from '../../../packages/core-api/src/mappers/game-picks.mapper';

const GAME = '00000000-0000-4000-8000-000000000001';
const TEAM = '00000000-0000-4000-8000-000000000002';
const SEAT = '00000000-0000-4000-8000-000000000003';

describe('toGamePickChange', () => {
  it('reads a pick with its team and no seat, a null confidence as cleared and an omitted one left out, so the save keeps the pick\'s own', () => {
    const pick = { sportEventRoundMatchId: GAME, holder: { kind: PickHolderKind.TEAM, sportEventParticipantId: TEAM } };
    const read = { sportEventRoundMatchId: GAME, sportEventParticipantId: TEAM, fedSeasonSeatId: null };
    expect(toGamePickChange({ ...pick, confidence: 2 })).toStrictEqual({ ...read, confidence: 2 });
    expect(toGamePickChange({ ...pick, confidence: null })).toStrictEqual({ ...read, confidence: null });
    expect(toGamePickChange(pick)).toStrictEqual(read);
  });

  it('reads a play-in-fed seat pick as its seat with no team', () => {
    expect(toGamePickChange({ sportEventRoundMatchId: GAME, holder: { kind: PickHolderKind.FED_SEAT, seasonSeatId: SEAT } })).toStrictEqual({ sportEventRoundMatchId: GAME, sportEventParticipantId: null, fedSeasonSeatId: SEAT });
  });
});

describe('toTrialGamePicks', () => {
  it('reads a preview\'s trial pick with no confidence as holding none, since no saved pick stands behind it', () => {
    expect(toTrialGamePicks({
      sportEventId: GAME, rules: { contestType: 'PICK_EM', mode: 'CONFIDENCE', rankedTopN: null },
      picks: [{ sportEventRoundMatchId: GAME, holder: { kind: PickHolderKind.TEAM, sportEventParticipantId: TEAM } }],
    })).toEqual([{ sportEventRoundMatchId: GAME, sportEventParticipantId: TEAM, fedSeasonSeatId: null, confidence: null }]);
  });
});
