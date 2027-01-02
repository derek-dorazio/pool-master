/** One entry's bracket as its opened leaderboard row draws it (#4096): who really plays each game, and who the entry's own picks put there. */
import { expect } from '@jest/globals';
import { PickHolderKind, PickOutcome } from '@poolmaster/shared/domain';
import { bracketSheetOf } from '../../../packages/core-api/src/modules/contests/bracket-sheet';
import type { BracketGames } from '../../../packages/core-api/src/modules/contests/bracket-standings';
import { EIGHT_SEEDS, NONE_WITHDRAWN, bracketPick, bracketSeatPick, eightTeamBracket, thirdPlaceBracket } from '../../support/bracket-fixtures';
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

  it('says what a pick of each side names, which side each pick is on, and how the pick that put a team on a later side stands', () => {
    const sheet = bracketSheetOf(bracket, [{ ...bracketPick(1, 'T8'), outcome: PickOutcome.BUSTED, points: 0 }, { ...bracketPick(5, 'T8'), ...pending }]);
    const [first, , , , semifinal] = sheet;
    const sideOfT8 = (game: typeof first) => game.sides.find((side) => side.predictedTeam?.name === 'Team T8');

    // The first round's sides hold their own teams, reached by no pick; the pick is on T8's side.
    expect(first.sides.map((side) => [side.pickHolder, side.reachedByPickOutcome])).toEqual(first.sides.map((side) => [{ kind: PickHolderKind.TEAM, participantId: side.team?.id }, null]));
    expect(first.pickedSideNumber).toBe(sideOfT8(first)?.sideNumber);
    // The semifinal's side holds T8 by the busted first-round pick; its other side waits, open.
    expect(sideOfT8(semifinal)).toMatchObject({ pickHolder: { kind: PickHolderKind.TEAM, participantId: 'T8' }, reachedByPickOutcome: PickOutcome.BUSTED });
    expect(semifinal.sides.filter((side) => side.pickHolder === null).map((side) => side.reachedByPickOutcome)).toEqual([null]);
    expect(semifinal.pickedSideNumber).toBe(sideOfT8(semifinal)?.sideNumber);
    // A game with no pick has no picked side.
    expect(sheet[1]?.pickedSideNumber).toBeNull();
  });

  it('names a fed seat as the holder of its side and puts the seat pick on that side', () => {
    const fed: BracketGames = { ...bracket, fedSeats: [{ seasonSeatId: 'seat-8', sportEventRoundMatchId: 'm1', sideNumber: AWAY_SIDE, seed: 8, seedGroupId: null, candidateParticipantIds: ['p-T8', 'p-T7'] }] };
    const sheet = bracketSheetOf(fed, [{ ...bracketSeatPick(1, 'seat-8'), outcome: PickOutcome.CORRECT, points: 1 }]);

    expect(sheet[0]?.sides.find((side) => side.sideNumber === AWAY_SIDE)?.pickHolder).toEqual({ kind: PickHolderKind.FED_SEAT, seasonSeatId: 'seat-8' });
    expect(sheet[0]?.pickedSideNumber).toBe(AWAY_SIDE);
    expect(sheet[4]?.sides.find((side) => side.predictedFedSeat !== null)).toMatchObject({ pickHolder: { kind: PickHolderKind.FED_SEAT, seasonSeatId: 'seat-8' }, reachedByPickOutcome: PickOutcome.CORRECT });
  });

  it('tells the final\'s sides how the semifinal picks that put their teams there stand, past a third-place game, whose own sides are reached by no pick', () => {
    const games = thirdPlaceBracket();
    const correct = { outcome: PickOutcome.CORRECT, points: 1 };
    const sheet = bracketSheetOf({ ...bracket, games, matches: games }, [
      ...[[1, 'T1'], [2, 'T4'], [3, 'T2'], [4, 'T3']].map(([game, team]) => ({ ...bracketPick(Number(game), String(team)), ...correct })),
      { ...bracketPick(5, 'T1'), ...correct },
      { ...bracketPick(6, 'T2'), outcome: PickOutcome.BUSTED, points: 0 },
      { ...bracketPick(7, 'T4'), ...pending },
      { ...bracketPick(8, 'T1'), ...pending },
    ]);
    const reachedOn = (matchNumber: number) => Object.fromEntries((sheet.find((game) => game.match.matchNumber === matchNumber)?.sides ?? [])
      .map((side) => [side.predictedTeam?.name ?? 'open', side.reachedByPickOutcome]));

    // The final is round 4 and the third-place game round 3: the final reads the semifinals, round 2.
    expect(reachedOn(8)).toEqual({ 'Team T1': PickOutcome.CORRECT, 'Team T2': PickOutcome.BUSTED });
    // A third-place game's sides hold the semifinals' losers, whom no pick sent there.
    expect(Object.values(reachedOn(7))).toEqual([null, null]);
  });
});
