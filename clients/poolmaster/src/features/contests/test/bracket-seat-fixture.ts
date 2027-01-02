import { emptyBracketGames } from './bracket-fixtures';

/**
 * A bracket's games as a root admin's seats read would send them: the API offers every first-round
 * seat of the first region, the second line of its first game is still empty, and it offers none later.
 */
export function seatBracketGames() {
  return emptyBracketGames().map((game, gameAt) => (game.roundNumber === 1 && game.seedGroupName === 'East' ? {
    ...game,
    sides: game.sides.map((side, sideAt) => ({
      ...side,
      choosableSeatId: `seat-${gameAt}-${sideAt}`,
      predictedTeam: gameAt === 0 && sideAt === 1 ? null : side.predictedTeam,
      pickHolder: gameAt === 0 && sideAt === 1 ? null : side.pickHolder,
    })),
  } : game));
}
