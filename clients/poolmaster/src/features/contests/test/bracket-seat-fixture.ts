import { drawBracket, type BracketDrawing } from '../bracket-view-model';
import { emptyBracketGames } from './bracket-fixtures';

/**
 * A bracket as a root admin's seats read would draw it: the API offers every first-round seat of
 * the first region, the second line of its first game is still empty, and it offers none later.
 */
export function seatBracketDrawing(): BracketDrawing {
  const drawing = drawBracket(emptyBracketGames());
  const [firstRegion] = drawing.regions;
  const [firstRound] = firstRegion.rounds;
  firstRound.games.forEach((drawn, gameAt) => drawn.lines.forEach((line, lineAt) => {
    line.choosableSeatId = `seat-${gameAt}-${lineAt}`;
    if (gameAt === 0 && lineAt === 1) line.team = null;
  }));
  return drawing;
}
