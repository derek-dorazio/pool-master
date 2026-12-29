/** How one pick of an opened lineup row reads (#4096), by what its event is scored by. */
import { expect } from '@jest/globals';
import { GameSideStatus, MatchStatus, ParticipantStandingStatus, SportEventParticipantStatus } from '@poolmaster/shared/domain';
import { shownRoundNumbers, toEntryStandingPick, toSurvivorStandingPick, type PickedParticipant } from '../../../packages/core-api/src/mappers/contest-entry-standing.mapper';

type ScoredPick = Parameters<typeof toEntryStandingPick>[0];
const pick: ScoredPick = { pickId: 'pick-1', sportEventParticipantId: 'row-1', pickedAt: '2026-10-04T20:00:00.000Z', slot: null, isDropped: false, golf: null, race: null, knockout: null, composite: null };
const participant: PickedParticipant = { participantId: 'p-1', name: 'Arrow', fieldStatus: SportEventParticipantStatus.ACTIVE, standingStatus: ParticipantStandingStatus.COMPLETE, eventDisplayPosition: '2', rounds: [], currentRoundNumber: null, race: null };
const shown = (scored: Partial<ScoredPick>, who: Partial<PickedParticipant> = {}) => toEntryStandingPick({ ...pick, ...scored }, { ...participant, ...who }, { tierNumber: null, price: null }, () => null);

describe('a pick of an opened lineup row', () => {
  it('shows a runner\'s points with its finish, unofficial and with no place until a result is in', () => {
    const race = { points: 5, pointsText: '5' };
    expect(shown({ race }, { race: { finishPosition: 1, startPosition: 3, resultStatus: GameSideStatus.FINISHED, isOfficial: true} })).toMatchObject({ totalText: '5', race: { finishPosition: 1, resultStatus: GameSideStatus.FINISHED, isOfficial: true }, golf: null, knockout: null, composite: null });
    expect(shown({ race }).race).toEqual({ finishPosition: null, resultStatus: null, isOfficial: false });
  });

  it('shows a player\'s summed points with their stat line, and no total for a pick nothing scored', () => {
    const stats = [{ stat: 'PASSING_YARDS' as const, value: 295, points: 29.5 }];
    expect(shown({ composite: { points: 29.5, pointsText: '29.5', gameCount: 1, stats } })).toMatchObject({ totalText: '29.5', composite: { gameCount: 1, stats } });
    expect(shown({}).totalText).toBeNull();
  });

  it('names a knocked-out team\'s next opponent as not known yet where its game has none', () => {
    const nextGame = { roundNumber: 2, opponentId: null, startsAt: null, inProgress: false };
    const knockout = { points: 1, pointsText: '1', wins: 1, upsetBonusPoints: 0, isAlive: true, outInRoundNumber: null, games: [], nextGame };
    expect(shown({ knockout }).knockout?.nextGame).toEqual({ roundNumber: 2, opponent: null, startsAt: null, inProgress: false });
  });
});

describe('the round columns of an opened lineup', () => {
  const round = (roundNumber: number) => ({ roundNumber, status: null, periodsCompleted: null, scoreText: 'E' });

  it('are every round a pick played or is scored for without playing, once each in order, and none for picks not scored by strokes', () => {
    expect(shownRoundNumbers([
      { golf: { rounds: [round(2), round(1)], currentRoundNumber: 2, unplayedRoundNumbers: [4, 3] } },
      { golf: { rounds: [round(1)], currentRoundNumber: 1, unplayedRoundNumbers: [] } },
      { golf: null },
    ])).toEqual([1, 2, 3, 4]);
    expect(shownRoundNumbers([{ golf: null }])).toEqual([]);
  });
});

describe('a survivor pick of a week not scored on the board', () => {
  it('shows none when the picked team is on neither side of its game', () => {
    const game = { sportEventRoundMatchId: 'match-1', kickoff: new Date(0), kickoffScheduled: true, status: MatchStatus.SCHEDULED, sides: [] };
    expect(toSurvivorStandingPick(game, null, 'row-1')).toBeNull();
  });
});
