/**
 * A save request's picks as the prediction service reads them: each names the team it says wins
 * (there are no tie picks, #2016).
 */
import { expect } from '@jest/globals';
import { toGamePickWrites } from '../../../packages/core-api/src/mappers/game-picks.mapper';

const GAME = '00000000-0000-4000-8000-000000000001';
const TEAM = '00000000-0000-4000-8000-000000000002';

describe('toGamePickWrites', () => {
  it('reads each pick with its team, an omitted confidence as none', () => {
    expect(toGamePickWrites({
      picks: [
        { sportEventRoundMatchId: GAME, sportEventParticipantId: TEAM, confidence: 2 },
        { sportEventRoundMatchId: GAME, sportEventParticipantId: TEAM },
      ],
    })).toEqual([
      { sportEventRoundMatchId: GAME, sportEventParticipantId: TEAM, confidence: 2 },
      { sportEventRoundMatchId: GAME, sportEventParticipantId: TEAM, confidence: null },
    ]);
  });
});
