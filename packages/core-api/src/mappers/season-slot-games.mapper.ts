/** Season slot games mapper (#2349): a Season slot's confirmed games and the feed games it can take, to their DTO. */
import type { SeasonSlotGamesDto } from '@poolmaster/shared/dto';
import type { SeasonSlotGames } from '../modules/events/season-slot-games-service';
import { toProviderSyncFindingDto } from './sync-findings.mapper';

export function toSeasonSlotGamesDto(slot: SeasonSlotGames): SeasonSlotGamesDto {
  return {
    seasonSlotId: slot.seasonSlotId,
    confirmable: slot.confirmable,
    editable: slot.editable,
    windowStartsAt: slot.window?.startsAt.toISOString() ?? null,
    windowEndsAt: slot.window?.endsAt.toISOString() ?? null,
    games: slot.games.map((game) => ({
      gameId: game.gameId,
      startsAt: game.startsAt.toISOString(),
      teams: game.teams.map((team) => ({ feedId: team.feedId, name: team.name })),
      seasonSlotId: game.seasonSlotId,
      proposed: game.proposed,
    })),
    findings: slot.findings.map(toProviderSyncFindingDto),
  };
}
