import type { ContestEntryRoundMatchPrediction } from '@poolmaster/shared/domain';
import { GamePicks, type GamePicksDeps } from '../../../packages/core-api/src/modules/contest-entry-picks/game-picks';
import { unexercised } from '../../support/unexercised';

const AT = new Date('2026-09-13T17:00:00.000Z');

const pickOf = (id: string, sportEventRoundMatchId: string, sportEventParticipantId: string | null): ContestEntryRoundMatchPrediction => ({
  id, contestEntryId: 'entry-1', sportEventRoundMatchId, sportEventParticipantId, fedSeasonSeatId: null, confidence: null, pickedAt: AT, void: null, settled: null, createdAt: AT, updatedAt: AT,
});

/** Picks over one stored match, `match-1`, whose sides now hold the Lions alone. */
function gamePicks(picks: ContestEntryRoundMatchPrediction[], askedRows: string[][]) {
  const deps: GamePicksDeps = {
    picks: {
      findPicksInEvents: async () => picks,
      findPicksInSeasonSlots: unexercised('findPicksInSeasonSlots'),
      findSettledWrong: unexercised('findSettledWrong'),
      lockForChange: unexercised('lockForChange'),
      writeChange: unexercised('writeChange'),
    },
    play: {
      findMatchWeeks: async (ids) => ids.filter((id) => id === 'match-1').map((id) => ({
        sportEventRoundMatchId: id, sportEventId: 'week-1', seasonSlotId: 'slot-1', fieldRows: [{ id: 'row-lions', sportEventId: 'week-1', participantId: 'lions' }],
      })),
      findFieldRows: async (ids) => {
        askedRows.push([...ids]);
        return ids.filter((id) => id === 'row-bears').map((id) => ({ id, sportEventId: 'week-1', participantId: 'bears' }));
      },
      findMatchSides: unexercised('findMatchSides'),
      findFieldRowsOf: unexercised('findFieldRowsOf'),
    },
  };
  return new GamePicks(deps);
}

describe('GamePicks season reads', () => {
  it('names a pick\'s team from its game\'s sides, and asks for the row by itself only where the team has left the game since', async () => {
    const asked: string[][] = [];

    const read = await gamePicks([pickOf('p1', 'match-1', 'row-lions'), pickOf('p2', 'match-1', 'row-bears')], asked).findByEntriesAndEvents(['entry-1'], ['week-1']);

    expect(read.map((pick) => [pick.id, pick.participantId, pick.seasonSlotId])).toEqual([['p1', 'lions', 'slot-1'], ['p2', 'bears', 'slot-1']]);
    expect(asked).toEqual([['row-bears']]);
  });

  it('leaves out a pick whose game or team is gone, and keeps a play-in seat\'s pick with no team', async () => {
    const read = await gamePicks([pickOf('gone-game', 'match-2', 'row-lions'), pickOf('gone-team', 'match-1', 'row-gone'), pickOf('seat', 'match-1', null)], []).findByEntriesAndEvents(['entry-1'], ['week-1']);

    expect(read.map((pick) => [pick.id, pick.participantId])).toEqual([['seat', null]]);
  });
});
