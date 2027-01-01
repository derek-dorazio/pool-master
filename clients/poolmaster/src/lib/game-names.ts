import { displayString } from '@poolmaster/contract/display-strings';
import type { EventFieldTeamDto } from './api';

/** How a game and its teams are named, wherever a screen names them. */

type NamedTeam = { name: string; shortName?: string | null };
type TeamOnSide = NamedTeam & { sportEventParticipantId: string };

/** A team's short name where it has one, so a game fits a phone row. */
export function teamLabel(team: NamedTeam): string {
  return team.shortName ?? team.name;
}

/** The name of a side's team as a game row names it, or null while the side has no team. */
export function sideTeamLabel(side: { team: NamedTeam | null }): string | null {
  return side.team ? teamLabel(side.team) : null;
}

/**
 * The line that names a game by its teams, "BUF at KC", or "BUF vs KC" at a neutral site. The sides
 * are named in the order the API sends them. A side `nameOf` has no name for is still to be decided.
 * `atSymbol` writes "@" for "at", where the line is one choice in a list.
 */
export function gameNameLine<Side>(
  game: { isNeutralSite: boolean; sides: readonly Side[] },
  nameOf: (side: Side) => string | null | undefined,
  { atSymbol = false }: { atSymbol?: boolean } = {},
): string {
  const [first, second] = game.sides.map((side) => nameOf(side));
  const undecided = displayString('word.sideToBeDecided');
  const key = game.isNeutralSite ? 'word.gameNameVs' : atSymbol ? 'word.gameNameAtSymbol' : 'word.gameNameAt';
  return displayString(key, { first: first ?? undecided, second: second ?? undecided });
}

/** Team names by field row id, from the event's field or the teams on its games, each named by `nameOf`. */
export function teamNamesByFieldRow(
  teams: readonly (EventFieldTeamDto | TeamOnSide)[],
  nameOf: (team: NamedTeam) => string,
): ReadonlyMap<string, string> {
  return new Map(teams.map((row) => ('participant' in row ? [row.id, nameOf(row.participant)] : [row.sportEventParticipantId, nameOf(row)])));
}

/** The teams on the given games' sides, leaving out a side still to be decided. */
export function teamsOnGames<Team extends TeamOnSide>(games: readonly { sides: readonly { team: Team | null }[] }[]): Team[] {
  return games.flatMap((game) => game.sides.flatMap((side) => (side.team ? [side.team] : [])));
}
