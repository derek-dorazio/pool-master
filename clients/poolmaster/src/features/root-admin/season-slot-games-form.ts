import type { SeasonSlotGamesDto } from '@/lib/api';

type SeasonSlotGame = SeasonSlotGamesDto['games'][number];

/** The games the slot holds now, by the provider's id: what the dialog starts ticked. */
export function confirmedGameIds(slot: SeasonSlotGamesDto): string[] {
  return slot.games.filter((game) => game.seasonSlotId === slot.seasonSlotId).map((game) => game.gameId);
}

/** Whether the ticked games differ from those the slot holds, whatever their order. */
export function gamesChanged(ticked: ReadonlySet<string>, confirmed: readonly string[]): boolean {
  return ticked.size !== confirmed.length || confirmed.some((gameId) => !ticked.has(gameId));
}

/** A game's teams as the feed sends them, each by its Season team's name where it is one: "Georgia vs sec-2". */
export function gameTeamsLabel(game: SeasonSlotGame): string {
  return game.teams.map((team) => team.name ?? team.feedId).join(' vs ');
}
