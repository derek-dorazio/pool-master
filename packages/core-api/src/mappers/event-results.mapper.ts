/** Event results mapper (#3284): the Games a root admin reads and corrects, each value with its source, to their DTO. */
import type { EventResultsResponse } from '@poolmaster/shared/dto';
import type { EventResultGame } from '../modules/events/event-results-reader';
import { toEnterableValueDto } from './admin-overrides.mapper';

export function toEventResultsResponse(games: readonly EventResultGame[]): EventResultsResponse {
  return {
    games: games.map((game) => ({
      gameId: game.gameId,
      gameNumber: game.gameNumber,
      values: game.values.map(toEnterableValueDto),
      sides: game.sides.map((side) => ({
        sideNumber: side.sideNumber,
        sportEventParticipantId: side.sportEventParticipantId,
        name: side.name,
        values: side.values.map(toEnterableValueDto),
      })),
    })),
  };
}
