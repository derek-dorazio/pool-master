/** One entry's bracket as its opened leaderboard row draws it (#4096): who really plays each game, and who the entry's own picks put there. */
import { expect } from '@jest/globals';
import { PickOutcome } from '@poolmaster/shared/domain';
import { bracketSheetOf } from '../../../packages/core-api/src/modules/contests/bracket-sheet';
import type { BracketGames } from '../../../packages/core-api/src/modules/contests/bracket-standings';
import { EIGHT_SEEDS, NONE_WITHDRAWN, bracketPick, bracketSeatPick, eightTeamBracket } from '../../support/bracket-fixtures';
import { AWAY_SIDE, HOME_SIDE } from '../../support/match-sides';

const matches = eightTeamBracket();
const bracket: BracketGames = {
  games: matches, matches, seedOf: EIGHT_SEEDS, withdrawn: NONE_WITHDRAWN, reseedByes: [], fedSeats: [],
  teams: [...EIGHT_SEEDS].map(([id, seed]) => ({ id, sportEventId: 'event-bracket', participantId: `p-${id}`, status: 'ACTIVE', seedNumber: seed ?? undefined, name: `Team ${id}` })),
};
const pending = { outcome: PickOutcome.PENDING, points: null };

describe('an entry\'s bracket sheet', () => {
  it('lists every game in bracket order, marks the final, and puts each picked winner on its next game\'s side while no team is really there yet', () => {
    const sheet = bracketSheetOf(bracket, [{ ...bracketPick(1, 'T8'), outcome: PickOutcome.BUSTED, points: 0 }, { ...bracketPick(5, 'T8'), ...pending }]);

    expect(sheet.map((game) => [game.match.roundNumber, game.match.matchNumber, game.isFinal])).toEqual([[1, 1, false], [1, 2, false], [1, 3, false], [1, 4, false], [2, 5, false], [2, 6, false], [3, 7, true]]);
    expect(sheet[0]?.pick).toMatchObject({ sportEventParticipantId: 'T8', outcome: PickOutcome.BUSTED, points: 0 });
    const semifinal = sheet[4]?.sides.map((side) => [side.team, side.predictedTeam?.name ?? null, side.predictedFedSeat]);
    expect(semifinal).toContainEqual([null, 'Team T8', null]);
    expect(sheet[1]?.pick).toBeNull();
  });

  it('puts a picked play-in-fed seat on a side as the seat with the teams that may come through it, and no predicted team until its play-in is final', () => {
    const fed: BracketGames = { ...bracket, fedSeats: [{ seasonSeatId: 'seat-8', sportEventRoundMatchId: 'm1', sideNumber: AWAY_SIDE, seed: 8, seedGroupId: null, candidateParticipantIds: ['p-T8', 'p-T7', 'p-unknown'] }] };
    const sheet = bracketSheetOf(fed, [{ ...bracketSeatPick(1, 'seat-8'), ...pending }]);

    expect(sheet[0]?.sides.map((side) => [side.sideNumber, side.predictedFedSeat])).toEqual([[AWAY_SIDE, { seasonSeatId: 'seat-8', seedNumber: 8, candidates: [{ name: 'Team T8' }, { name: 'Team T7' }] }], [HOME_SIDE, null]]);
    expect(sheet[0]?.pick?.fedSeasonSeatId).toBe('seat-8');
  });
});
