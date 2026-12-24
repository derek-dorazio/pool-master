/** Unplaced games mapper (#3737): the provider games an event's bracket holds no match for, to their DTO. */
import type { UnplacedGameDto } from '@poolmaster/shared/dto';
import type { UnplacedGame } from '../modules/events/unplaced-games-read';

export function toUnplacedGameDto(game: UnplacedGame): UnplacedGameDto {
  return {
    providerGameId: game.providerGameId,
    roundNumber: game.roundNumber,
    home: game.home,
    away: game.away,
    reason: game.reason,
  };
}
